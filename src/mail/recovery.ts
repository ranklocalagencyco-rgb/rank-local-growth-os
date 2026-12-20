import "server-only";
import { z } from "zod";
import { MailError, type Envelope, type MailProvider } from "./provider";

export type Source = Pick<MailProvider, "read" | "changes"> & {
  history: string;
  list(page?: string): Promise<{items: Envelope[]; page?: string}>;
};
const serial = z.string().regex(/^[0-9]{1,30}$/);
const page = z.string().min(1).max(2048).optional();
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const boundary = z.discriminatedUnion("phase", [
  z.strictObject({phase: z.literal("full"), anchor: serial, page}),
  z.strictObject({phase: z.literal("delta"), cursor: z.strictObject({since: serial, page})}),
  z.strictObject({phase: z.literal("review"), history: serial}),
]);
// Freeze the bounded list of IDs. A numeric offset into a re-fetched page can
// skip an objection when newer mail shifts the entries between attempts.
export const position = z.union([boundary, z.strictObject({
  phase: z.literal("batch"),
  remaining: z.array(z.strictObject({message: id, thread: id})).min(1).max(50),
  after: boundary,
})]);
export type Position = z.infer<typeof position>;
export interface RecoveryStore {
  hold(expected: Position): Promise<void>;
  known(thread: string): Promise<boolean>;
  // Idempotent and atomic per mailbox/message. Commit before dropping the ID.
  stopAndRecord(ref: Envelope, mail: Awaited<ReturnType<Source["read"]>>): Promise<void>;
  checkpoint(expected: Position, next: Position, reason?: "defer" | "outgoing"): Promise<void>;
}

export async function recoverPage(source: Source, store: RecoveryStore, at: Position, deadline: number): Promise<Position> {
  if (at.phase === "review") throw new MailError("blocked");
  await store.hold(at);
  const timeLeft = () => Number.isFinite(deadline) && deadline - Date.now() >= 9000;
  if (!timeLeft()) throw new MailError("unavailable");
  let current = at;
  if (current.phase !== "batch") {
    let after: z.infer<typeof boundary>, refs: Envelope[];
    if (current.phase === "full") {
      const result = await source.list(current.page);
      if (result.page && result.page === current.page) throw new MailError("resync");
      refs = result.items;
      after = result.page ? {...current, page: result.page} : {phase: "delta", cursor: {since: current.anchor}};
    } else {
      try {
        const result = await source.changes(current.cursor);
        refs = result.added;
        after = result.next.page ? {phase: "delta", cursor: result.next} : {phase: "review", history: result.next.since};
      } catch (e) {
        if (!(e instanceof MailError) || e.code !== "resync") throw e;
        const full: Position = {phase: "full", anchor: source.history};
        await store.checkpoint(current, full);
        return full;
      }
    }
    const seen = new Map<string, Envelope>();
    for (const ref of refs) {
      const old = seen.get(ref.message);
      if (old && old.thread !== ref.thread) throw new MailError("invalid");
      seen.set(ref.message, ref);
    }
    const next = position.safeParse(seen.size ? {phase: "batch", remaining: [...seen.values()], after} : after);
    if (!next.success) throw new MailError("invalid");
    await store.checkpoint(current, next.data);
    if (next.data.phase !== "batch") return next.data;
    current = next.data;
  }

  // Visit each reference at most once per call. An unsupported message
  // stays queued without concealing later objections in this same batch.
  let visits = current.remaining.length;
  while (visits-- > 0 && timeLeft()) {
    const [ref, ...remaining] = current.remaining;
    let reason: "defer" | "outgoing" | undefined;
    if (await store.known(ref.thread)) {
      if (!timeLeft()) return current;
      try {
        const mail = await source.read(ref);
        if (mail.outgoing) reason = "outgoing";
        else await store.stopAndRecord(ref, mail);
      } catch (error) {
        if (!(error instanceof MailError) || error.code !== "invalid") throw error;
        if (!remaining.length) return current;
        remaining.push(ref);
        reason = "defer";
      }
    }
    const next: Position = remaining.length ? {...current, remaining} : current.after;
    await store.checkpoint(current, next, reason);
    if (next.phase !== "batch") return next;
    current = next;
  }
  return current;
}
