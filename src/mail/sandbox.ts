import { z } from "zod";

export const fixtures = {
  interested: "Yes, please send it.",
  cost: "How much does it cost?",
  details: "Could you explain the next step?",
  timing: "Try again next quarter.",
  decline: "We are not interested.",
  unclear: "Possibly.",
  away: "Automatic reply: out of office.",
  failed: "Delivery failed: address rejected.",
  remove: "Please remove me from your list.",
  privacy: "I have a privacy complaint. Do not contact us.",
} as const;
export const reviewChoices = ["positive", "pricing", "question", "later", "negative", "ambiguous", "unsubscribe", "complaint", "bounce"] as const;
export type Intent = typeof reviewChoices[number] | "system";
export const followUp = "Would you like me to send the information I offered?";

/** For fixed fictional examples only. No arbitrary inbox content is accepted. */
export function classifyFixture(text: string): Intent {
  const line = text.toLowerCase().replaceAll("’", "'").replace(/\s+/g, " ").trim();
  if (/privacy complaint|data complaint/.test(line)) return "complaint";
  if (/unsubscribe|remove (me|us)|stop (emailing|contacting)|do(?: not|n't) contact|^stop\b/.test(line)) return "unsubscribe";
  if (/delivery failed|address rejected/.test(line)) return "bounce";
  if (line.startsWith("automatic reply:")) return "system";
  if (/not interested|no thanks/.test(line)) return "negative";
  if (/price|cost|how much/.test(line)) return "pricing";
  if (/next quarter|try again/.test(line)) return "later";
  if (/yes, please|please send/.test(line)) return "positive";
  return line.endsWith("?") ? "question" : "ambiguous";
}

const ids = { prospectId: z.string().uuid(), draftId: z.string().uuid() };
const linked = { ...ids, parentId: z.string().uuid() };
const command = z.discriminatedUnion("kind", [
  z.object({ ...ids, kind: z.literal("first") }).strict(),
  z.object({ ...linked, kind: z.literal("follow") }).strict(),
  z.object({ ...linked, kind: z.literal("stop") }).strict(),
  z.object({ ...linked, kind: z.literal("reply"), fixture: z.enum(Object.keys(fixtures) as [keyof typeof fixtures, ...(keyof typeof fixtures)[]]) }).strict(),
  z.object({ ...linked, kind: z.literal("review"), intent: z.enum(reviewChoices) }).strict(),
]);

export function parseMailForm(form: FormData) {
  const entries = [...form.entries()].filter(([key]) => !key.startsWith("$ACTION_"));
  if (entries.some(([key]) => form.getAll(key).length !== 1)) return null;
  const result = command.safeParse(Object.fromEntries(entries));
  return result.success ? result.data : null;
}

export function stopsSequence(kind: string, intent: Intent | null) {
  return kind === "stop" || kind === "review" || (kind === "reply" && intent !== "system");
}
export function hardStop(intent: Intent | null) {
  return intent === "unsubscribe" || intent === "complaint" || intent === "bounce";
}

// The inbox queue reflects the newest human reply. Preserve older replies
// and every owner correction in the activity log, including safety escalations.
type ThreadEvent = Pick<import("@/db/types").SandboxMailEvent, "id"|"parent_id"|"kind"|"intent">;
export function awaitingPositiveReview(events: ThreadEvent[]) {
  if (events.some(e => e.kind === "stop" || hardStop(e.intent))) return false;
  const latest = events.filter(e => e.kind === "reply" && e.intent !== "system").at(-1);
  return latest?.intent === "positive" && !events.some(e => e.kind === "review" && e.parent_id === latest.id);
}
