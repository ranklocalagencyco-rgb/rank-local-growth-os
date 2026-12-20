import { z } from "zod";
import { fixtures } from "@/mail/sandbox";
import { draftId, matchesDraft, renderDraft, researchInput, researchSnapshotSchema, type DraftContent } from "@/research/model";

const id = z.string().uuid();
const ids = { prospectId: id, draftId: id, reviewId: id };
const zone = z.enum(["Europe/London", "Asia/Bangkok", "UTC"]);
const outcome = z.enum(["proposal", "won", "lost"]);
const note = (size: number) => z.string().trim().min(1).max(size).refine(value => !value.includes(String.fromCharCode(0)));
const command = z.discriminatedUnion("kind", [
  z.strictObject({ ...ids, kind: z.literal("open") }),
  z.strictObject({ ...ids, kind: z.literal("meet"), zone, minutes: z.enum(["15", "30", "45", "60"]),
    start: z.iso.datetime({ local: true, precision: -1 }).regex(/^20\d\d-\d\d-\d\dT\d\d:\d\d$/) }),
  z.strictObject({ ...ids, kind: z.literal("result"), meeting: id, outcome, goal: note(400), notes: note(1200), next: note(240) }),
]);

export function parsePipeline(form: FormData) {
  const entries = [...form].filter(([key]) => !key.startsWith("$ACTION_"));
  if (entries.some(([key]) => form.getAll(key).length !== 1)) return null;
  const result = command.safeParse(Object.fromEntries(entries));
  return result.success ? result.data : null;
}

export function briefV1(research: DraftContent["research_json"]) {
  const idea = {
    first_website: ["How do customers currently check your work before calling?", "If referrals already work, what would a website need to add?"],
    website: ["Where do people ask for a quote on the site?", "If a rebuild feels excessive, could one page solve the problem?"],
    local_seo: ["Which towns bring in the right enquiries?", "If visibility seems fine, how do you measure the quality of local leads?"],
  }[research.offer];
  return {
    focus: idea[0], objection: idea[1],
    questions: ["Which jobs would you like more of?", "What would make this worthwhile over the next three months?"],
    caution: "Confirm the finding on the call. Never promise rankings, revenue or lead numbers. No case study has been verified for this brief.",
  };
}

const count = z.number().int().nonnegative();
const metrics = z.strictObject({
  candidates: count, resolved: count, scored: count, audited: count, approved: count, rejected: count,
  sent: count, replied: count, positive: count, opened: count, meetings: count, won: count, lost: count,
  failedJobs: count, runs: count, usd: z.number().nonnegative(),
});
const replyKey = z.enum(["reply:interested", "reply:details", "reply:cost", "reply:unclear"]);
const card = z.strictObject({
  prospect_id: id,
  interest: z.strictObject({ review: id, reply: replyKey, research: researchSnapshotSchema }),
  meeting_reply: replyKey.nullable(), opportunity: id.nullable(), meeting: id.nullable(), start_at: z.iso.datetime({ offset: true }).nullable(),
  timezone: zone.nullable(), minutes: z.union([z.literal(15), z.literal(30), z.literal(45), z.literal(60)]).nullable(), brief_version: z.literal("brief/v1").nullable(),
  outcome: outcome.nullable(), goal: note(400).nullable(), notes: note(1200).nullable(), next_step: note(240).nullable(),
});
const board = z.strictObject({
  workspace: id, metrics, cards: z.array(z.union([card, z.strictObject({ prospect_id: id })])).max(100),
});

export function readBoard(data: unknown, workspace: string, now: Date, days: number) {
  const { workspace: scope, cards, metrics } = board.parse(data);
  if (workspace !== scope || metrics.positive !== cards.length || new Set(cards.map(c => c.prospect_id)).size !== cards.length) {
    throw new Error("Incomplete or mismatched board");
  }
  const rows = cards.flatMap(c => {
    if (!("interest" in c)) return [];
    const state = c.interest.research;
    const q = state.qualification;
    if (q.workspace_id !== scope || q.id !== c.prospect_id) throw new Error("Mismatched prospect");
    const input = researchInput(state, now, days);
    const draft = draftId(state);
    if (!input || state.review?.decision !== "approved_internal" || state.review.draft_id !== draft || !matchesDraft(state, input)) return [];
    const content = renderDraft(input, state);
    const reply = fixtures[c.interest.reply.slice(6) as keyof typeof fixtures];
    if (!c.meeting && (c.meeting_reply || c.start_at || c.minutes || c.timezone || c.brief_version)) throw new Error("Orphan meeting details");
    if (!c.outcome && (c.goal || c.notes || c.next_step)) throw new Error("Orphan call details");
    if (c.meeting && (!c.meeting_reply || !c.opportunity || !c.start_at || !c.minutes || !c.timezone || !c.brief_version)) throw new Error("Incomplete meeting");
    if (c.outcome && (!c.meeting || !c.goal || !c.notes || !c.next_step)) throw new Error("Incomplete result");
    return [{
      prospectId: q.id, draftId: draft, reviewId: c.interest.review, name: q.display_name, city: q.city,
      opportunity: c.opportunity, reply, content, audit: input.audit?.id,
      meetingReply: c.meeting_reply ? fixtures[c.meeting_reply.slice(6) as keyof typeof fixtures] : null,
      meeting: c.meeting, start: c.start_at, minutes: c.minutes, zone: c.timezone,
      brief: c.meeting ? briefV1(content.research_json) : null,
      result: c.outcome ? { outcome: c.outcome, goal: c.goal, notes: c.notes, next: c.next_step } : null,
    }];
  });
  return { metrics, rows, paused: cards.length - rows.length };
}

export function rate(part: number, total: number) {
  return total ? Math.round(part / total * 1000) / 10 + "%" : "—";
}

export function meetingTime(instant: string, timeZone: string) {
  return new Intl.DateTimeFormat("en-GB", { timeZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(instant));
}
