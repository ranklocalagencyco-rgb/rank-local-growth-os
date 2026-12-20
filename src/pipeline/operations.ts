import { z } from "zod";
import { readSalesBoard } from "./sales";

const count = z.number().int().nonnegative();
const instant = z.iso.datetime({ offset: true });
const id = z.string().uuid();
export const flows = {
  "discovery.run": "Business discovery",
  "candidate.resolve": "Prospect matching",
  "audit.run": "Website audits",
  "audit.performance": "Performance checks",
  "audit.score": "Audit scoring",
  "sandbox.simulate": "Test inbox receipts",
  other: "Unrecognised workflow",
};
const flow = z.enum(["discovery.run","candidate.resolve","audit.run","audit.performance","audit.score","sandbox.simulate","other"]);
const healthSchema = z.strictObject({
  workspace: id, asOf: instant, held: z.boolean(), paused: z.boolean(), touches: count,
  flows: z.array(z.strictObject({
    flow, queued: count, running: count, completed: count, failed: count, dead: count, stale: count,
    seconds: z.number().nonnegative().nullable(), latest: instant,
  })).max(7),
  issues: z.array(z.strictObject({
    flow, id, status: z.enum(["running","failed","dead_letter"]), attempts: count,
    touched: instant, stale: z.boolean(), retryAt: instant.nullable(),
  })).max(12),
});

export function readHealth(raw: unknown, workspace: string) {
  const h = healthSchema.parse(raw);
  const byFlow = new Map(h.flows.map(f => [f.flow,f]));
  const affected = h.flows.reduce((sum,f) => sum + f.failed + f.dead + f.stale, 0);
  if (h.workspace !== workspace || byFlow.size !== h.flows.length || h.flows.some(f => f.stale > f.running)
    || h.issues.length !== Math.min(12, affected) || new Set(h.issues.map(i=>i.id)).size !== h.issues.length
    || h.issues.some(i => !byFlow.has(i.flow) || (i.status === "running") !== i.stale ||
      (i.retryAt && (i.flow !== "audit.score" || i.status !== "failed" || !i.attempts ||
        Date.parse(i.retryAt) <= Date.parse(h.asOf))))) throw new Error("Inconsistent job summary");
  return { ...h, affected };
}

const retry = z.strictObject({ job: id, attempt: z.string().regex(/^[1-9]\d{0,8}$/).transform(Number), due: instant });
export function parseRetry(form: FormData) {
  const fields = [...form].filter(([key]) => !key.startsWith("$ACTION_"));
  if (fields.length !== 3) return null;
  const parsed = retry.safeParse(Object.fromEntries(fields));
  return parsed.success ? parsed.data : null;
}

const counts = {sent: count, replies: count, meetings: count, won: count};
const report = z.strictObject({
  board: z.unknown(),
  summary: z.strictObject({
    groups: z.array(z.strictObject({
      dimension: z.enum(["Campaign","Category","Town","Score"]), label: z.string(), prospects: count, ...counts,
    })),
    costs: z.array(z.strictObject({provider: z.string(), requests: count, usd: z.number().nonnegative()})),
    auditFailures: count, bounces: count, objections: count, corrections: count,
  }),
  cohorts: z.tuple([z.strictObject({days:z.literal(7), ...counts}),z.strictObject({days:z.literal(30), ...counts})]),
  answers: count, edits: count,
  plans: z.array(z.strictObject({id, draft_id:id, due_at:instant})).max(100),
});

export function readOperations(raw: unknown, workspace: string, now: Date, days: number) {
  const {board: snapshot, summary, cohorts, plans, answers, edits} = report.parse(raw);
  const board = readSalesBoard(snapshot,workspace,now,days);
  const [week,month] = cohorts;
  const f = board.metrics;
  if (edits > answers || (board.held && plans.length) ||
      cohorts.some(c => c.won > c.meetings || c.meetings > c.replies || c.replies > c.sent) ||
      week.sent > month.sent || week.replies > month.replies || week.meetings > month.meetings || week.won > month.won ||
      month.sent > f.sent || month.replies > f.replied || month.meetings > f.meetings || month.won > f.won)
    throw new Error("Inconsistent operations report");
  const tasks = board.rows.flatMap(row => row.handoff && !row.done && row.result
    ? [{id:row.prospectId,when:row.handoff.due,title:row.result.next,href:"/pipeline#p-"+row.prospectId}] : []);
  const queue = [...plans.map(p => ({
    id:p.id, when:p.due_at, title:"Review follow-up · "+p.draft_id.slice(0,8), href:"/mail-sandbox#thread-"+p.draft_id,
  })), ...tasks].sort((a,b) => Date.parse(a.when)-Date.parse(b.when));
  return { ...summary, cohorts, queue, approved:answers, edits, funnel:f, held:board.held };
}
