import { z } from "zod";
import { proposalDetails } from "./controls";
import { meetingTime, readBoard } from "./model";

const id = z.string().uuid();
const keys = { prospect: id, draft: id, anchor: id };
const action = z.discriminatedUnion("kind", [
  z.strictObject({ ...keys, kind: z.literal("answer"), due: z.null(), details: z.strictObject({ body: z.string().min(1).max(800) }) }),
  z.strictObject({ ...keys, kind: z.literal("handoff"), due: z.iso.datetime({ offset: true }), details: proposalDetails }),
  z.strictObject({ ...keys, kind: z.enum(["done","won","lost"]), due: z.null(), details: z.strictObject({}) }),
]);
const count = z.number().int().nonnegative();
const sales = z.strictObject({
  held: z.boolean(), snapshot: z.unknown(), won: count, lost: count, actions: z.array(action).max(300),
});

type BaseRow = ReturnType<typeof readBoard>["rows"][number];

export function readSalesBoard(raw: unknown, workspace: string, now: Date, days: number) {
  const { held, snapshot, won, lost, actions } = sales.parse(raw);
  const board = readBoard(snapshot, workspace, now, days);
  const metrics = { ...board.metrics, won: board.metrics.won + won, lost: board.metrics.lost + lost };
  if ((held && (board.rows.length || actions.length)) || metrics.won + metrics.lost > metrics.meetings) {
    throw new Error("Inconsistent pipeline");
  }
  const rows = board.rows.map(row => {
    const events = actions.filter(a => a.prospect === row.prospectId);
    const unique = new Set(events.map(a => a.kind === "lost" || a.kind === "won" ? "close" : a.kind));
    const answer = events.find(a => a.kind === "answer");
    const handoff = events.find(a => a.kind === "handoff");
    const done = events.some(a => a.kind === "done");
    const closed = events.find(a => a.kind === "won" || a.kind === "lost")?.kind;
    if (unique.size !== events.length || events.some(a => a.draft !== row.draftId) ||
        (answer && (row.result || answer.anchor !== row.reviewId)) ||
        (handoff && row.result?.outcome !== "proposal") || ((done || closed) && !handoff)) {
      throw new Error("Inconsistent proposal actions");
    }
    if (handoff) {
      const wall = new Intl.DateTimeFormat("sv-SE", {
        timeZone: "Europe/London", dateStyle: "short", timeStyle: "medium",
      }).format(new Date(handoff.due));
      if (wall !== handoff.details.due + " 09:00:00") throw new Error("Inconsistent task date");
    }
    return { ...row, answer: answer?.details.body, handoff, closed, done };
  });
  return { rows, metrics, held, paused: board.paused };
}

export type SalesRow = ReturnType<typeof readSalesBoard>["rows"][number];

export function workList(rows: SalesRow[], now: Date) {
  return rows.map(row => {
    const label = row.closed ?? row.result?.outcome;
    const base = { id: row.prospectId, name: row.name };
    if (row.handoff && !row.done && row.result) {
      const at = Date.parse(row.handoff.due);
      return { ...base, rank: at <= +now ? 0 : 3, at, title: row.result.next,
        status: at <= +now ? "Due" : "Scheduled", when: row.handoff.due };
    }
    if (label === "won" || label === "lost") return null;
    if (row.result) return { ...base, rank: 2, at: 0, title: row.handoff ? "Review the proposal decision" : "Prepare proposal brief", status: "Proposal" };
    if (row.start) {
      const at = Date.parse(row.start);
      const ended = +now >= at + (row.minutes ?? 0) * 60000;
      return { ...base, rank: at <= +now ? 1 : 3, at, when: row.start,
        title: ended ? "Check the call outcome" : "Review the call brief", status: ended ? "Outcome due" : "Meeting" };
    }
    return { ...base, rank: 4, at: 0, title: row.opportunity ? "Record agreed meeting" : "Review opportunity", status: "Interest" };
  }).filter(item => item !== null).sort((a,b) => a.rank - b.rank || a.at - b.at || a.name.localeCompare(b.name));
}

export function callSheet(row: BaseRow) {
  if (!row.brief || !row.start) return null;
  const info = row.content.research_json;
  return [
    "Rank Local Agency · Private call brief", [row.name,row.city].filter(Boolean).join(" · "),
    "London · " + meetingTime(row.start, "Europe/London") + " / Bangkok · " + meetingTime(row.start, "Asia/Bangkok") + " / " + row.minutes + " min",
    "Recommended service · " + info.offerName, info.strength, info.summary, info.observation,
    "Reply at booking · " + row.meetingReply, "Latest reviewed reply · " + row.reply,
    "Questions", ...[row.brief.focus, ...row.brief.questions].map((q,i) => (i+1) + ". " + q),
    "If they hesitate · " + row.brief.objection, row.brief.caution,
    "Evidence", ...info.sources.map(s => [s.date, s.label, s.value].join(" · ")),
    "Original message", row.content.subject, row.content.body_text,
  ].join("\n\n");
}

export function proposalInputs(row: SalesRow) {
  if (!row.handoff || row.result?.outcome !== "proposal") return null;
  const d = row.handoff.details;
  const list = (value?: string) => value ? [value] : [];
  return {
    version: "proposal-inputs/v1", prospect_id: row.prospectId, meeting_id: row.meeting,
    opportunity_id: row.opportunity, recommended_offer: row.content.research_json.offerName,
    problem_summary: list(d.problem), agreed_goals: [row.result.goal], requirements: [row.result.notes],
    scope_recommendation: list(d.scope), objections: list(d.objections), exclusions: list(d.exclusions),
    assumptions: list(d.assumptions), risks: list(d.risks), commercial_notes: list(d.budget),
    timeline_notes: list(d.timing), decision_process: list(d.decision), next_step: row.result.next,
    review_at: row.handoff.due, commercial_approval_required: true,
  };
}
