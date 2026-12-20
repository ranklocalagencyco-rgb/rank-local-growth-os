import "server-only";
import { z } from "zod";
import { verifyOwner } from "@/auth/session";
import { createClient } from "../../utils/supabase/server";
import { fixtures } from "@/mail/sandbox";
import { classify } from "@/mail/inbox";
import { MailError, type Envelope, type Cursor } from "@/mail/provider";
import { position, recoverPage, type Source, type Position } from "@/mail/recovery";
import { mailEnabled } from "./mail-writes";

// Synthetic read-only source only. No route, worker, schedule or transport.
// The sandbox uses exactly one mailbox and draft UUIDs as thread IDs.
export async function syncRehearsal(provider: Pick<Source, "read"|"changes"|"list"> & {
  profile(): Promise<{address:string; history:string}>;
}, initial: string, deadline: number) {
  if (!mailEnabled() || !/^[0-9]{1,30}$/.test(initial)) throw new MailError("blocked");
  const access = await verifyOwner(await createClient());
  if (access.status !== "owner") throw new MailError("blocked");
  const {workspaceId, userId, client} = access.owner;
  const stamp = access.stamp;
  let revision: string | null = null;
  async function checkOwner() {
    const fresh = await verifyOwner(await createClient());
    if (fresh.status !== "owner" || fresh.stamp !== stamp || fresh.owner.workspaceId !== workspaceId ||
        fresh.owner.userId !== userId) throw new MailError("blocked");
  }
  async function step(op: "open"|"checkpoint"|"ingest", next: Cursor | Position | null, ref?: Envelope, intent?: string) {
    await checkOwner();
    const {data, error} = await client.rpc("inbox_step", {
      p_workspace_id: workspaceId, p_owner_id: userId, p_op: op, p_expected: revision,
      p_next: next, p_thread: ref?.thread ?? null, p_message: ref?.message ?? null, p_intent: intent ?? null,
    });
    if (error) throw new MailError("unavailable");
    if (!data || !("revision" in data) || !data.revision) throw new MailError("blocked");
    const result = position.safeParse(data.position);
    if (!result.success) throw new MailError("blocked");
    revision = data.revision;
    return result.data;
  }
  const current = await step("open", {since: initial});
  if (current.phase === "review") return current;
  if (!Number.isFinite(deadline) || deadline - Date.now() < 9000) throw new MailError("unavailable");
  const profile = await provider.profile();
  if (profile.address !== `owner@${workspaceId}.invalid` || !/^[0-9]{1,30}$/.test(profile.history)) throw new MailError("blocked");
  return recoverPage({
    history: profile.history,
    list: async page => { await checkOwner(); return provider.list(page); },
    changes: async cursor => { await checkOwner(); return provider.changes(cursor); },
    read: async ref => { await checkOwner(); return provider.read(ref); },
  }, {
    async hold(expected) {
      // open committed the hold before even the profile read.
      if (expected !== current || !revision) throw new MailError("blocked");
    },
    async known(thread) {
      if (!z.string().uuid().safeParse(thread).success) return false;
      const {data,error} = await client.from("sandbox_mail_events").select("id")
        .eq("workspace_id",workspaceId).eq("draft_id",thread).eq("kind","first").maybeSingle();
      if (error) throw new MailError("unavailable");
      return !!data;
    },
    async stopAndRecord(ref, mail) {
      if (!Object.values<string>(fixtures).includes(mail.text) ||
          !/^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+\.invalid$/.test(mail.sender)) throw new MailError("invalid");
      await step("ingest", null, ref, classify(mail.text));
    },
    async checkpoint(from, next, reason) {
      const ref = from.phase === "batch" && reason ? from.remaining[0] : undefined;
      await step("checkpoint", next, ref, reason);
    },
  }, current, deadline);
}
