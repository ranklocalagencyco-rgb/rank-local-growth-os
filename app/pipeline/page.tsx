import Link from "next/link";
import { notFound } from "next/navigation";
import { mailEnabled } from "@/data/mail-writes";
import { pipeline, results } from "@/data/pipeline-writes";
import { meetingTime, rate } from "@/pipeline/model";
import { FormSubmit } from "@/ui/form-submit";
import { FollowThrough } from "./follow-through";
import { callSheet, workList } from "@/pipeline/sales";
import { saveStep } from "./actions";
import "./pipeline.css";

type Board = NonNullable<Awaited<ReturnType<typeof pipeline>>>;
type Row = Board["rows"][number];

function Measures({ metrics: m }: { metrics: Board["metrics"] }) {
  return <section className="panel measures" aria-label="Lifetime funnel">
    <div className="flow">{[
      ["Simulated", m.sent], ["Replied", m.replied], ["Positive reviews", m.positive],
      ["Opportunities", m.opened], ["Meetings", m.meetings], ["Won", m.won],
    ].map(([label, count]) => <div key={label}><span>{label}</span><strong>{count}</strong></div>)}</div>
    <details>
      <summary>Meeting rate {rate(m.meetings, m.sent)} · Costs and funnel details</summary>
      <p>Lifetime totals count each prospect once per step, including paused cases. Automatic replies and bounces are excluded from replies.
        Meeting rate uses prospects with a simulated first message as the denominator.</p>
      <p>Reply rate {rate(m.replied, m.sent)} · Positive review to meeting {rate(m.meetings, m.positive)} · Lost {m.lost}</p>
      <p>{m.candidates} discovery records · {m.resolved} distinct matches · {m.scored} scored · {m.audited} audited · {m.approved} drafts approved · {m.rejected} rejected</p>
      <p>These earlier counts can include manually added prospects and sites without an audit. They are separate workspace totals.</p>
      <p>Recorded discovery cost across {m.runs} runs · {m.runs ? "$" + m.usd.toFixed(6) + " USD" : "No runs"}.
        Hosting and unreported provider charges are excluded. Meetings use no paid API.</p>
      <p>Failed or dead-letter jobs · {m.failedJobs}</p>
    </details>
  </section>;
}

function Keys({ row, kind }: { row: Row; kind: "open" | "meet" | "result" }) {
  return <>
    <input type="hidden" name="kind" value={kind} />
    <input type="hidden" name="prospectId" value={row.prospectId} />
    <input type="hidden" name="reviewId" value={row.reviewId} />
    <input type="hidden" name="draftId" value={row.draftId} />
  </>;
}

function Brief({ row }: { row: Row }) {
  const info = row.content.research_json;
  const b = row.brief;
  const sheet = callSheet(row);
  if (!b || !row.start) return null;
  return <>
    <div className="clock">
      <strong>London · {meetingTime(row.start, "Europe/London")}</strong>
      <span>Bangkok · {meetingTime(row.start, "Asia/Bangkok")}</span>
      <span>{row.minutes} min · entered in {row.zone}</span>
    </div>
    <h3>Pre-call brief</h3>
    {sheet && <a className="primary-link" download={"call-"+row.prospectId+".txt"}
      href={"data:text/plain;charset=utf-8,"+encodeURIComponent(sheet)}>Download private call brief ↓</a>}
    {row.meetingReply !== row.reply && <p>Reply at booking · “{row.meetingReply}”</p>}
    <p>{info.strength} {info.summary}</p>
    <p>{info.observation}</p>
    <strong>Confirm their priorities, then agree a next step</strong>
    <ol>{[b.focus, ...b.questions].map(question => <li key={question}>{question}</li>)}</ol>
    <p><strong>If they hesitate</strong> · {b.objection}</p>
    <p className="notice warning">{b.caution}</p>
    <details>
      <summary>Evidence and original message</summary>
      {info.sources.map(s => <p key={s.id}>{s.label} · {s.date}<br />{s.value}</p>)}
      {row.audit && <Link className="primary-link" href={"/audits/" + row.audit + "/report"}>Open private audit</Link>}
      <p><strong>{row.content.subject}</strong></p><p className="copy">{row.content.body_text}</p>
      <Link className="primary-link" href={"/mail-sandbox#thread-" + row.draftId}>View conversation</Link>
    </details>
  </>;
}

function Action({ row }: { row: Row }) {
  if (!row.opportunity) return <form action={saveStep}>
    <Keys row={row} kind="open" /><FormSubmit label="Open opportunity" pendingLabel="Checking…" />
  </form>;
  if (!row.meeting) return <form action={saveStep}>
    <Keys row={row} kind="meet" />
    <p>Record one agreed time. Check the time zone before saving. This entry is final.</p>
    <div className="slot">
      <label>Meeting date and time<input name="start" type="datetime-local" required /></label>
      <label>Time zone<select name="zone"><option>Europe/London</option><option>Asia/Bangkok</option><option>UTC</option></select></label>
      <label>Duration<select name="minutes" defaultValue="30">{[15, 30, 45, 60].map(n => <option key={n} value={n}>{n} min</option>)}</select></label>
    </div>
    <FormSubmit label="Record meeting and prepare brief" pendingLabel="Preparing…" />
  </form>;
  if (row.result) return <section className="handoff">
    <h3>Call summary · {row.result.outcome === "proposal" ? "Proposal requested" : row.result.outcome}</h3>
    <p><strong>Goal</strong> · {row.result.goal}</p>
    <p className="copy"><strong>Needs and constraints</strong> · {row.result.notes}</p>
    <p><strong>Next step</strong> · {row.result.next}</p>
  </section>;
  if (row.start && Date.parse(row.start) > Date.now()) return <p>Refresh once the meeting starts to record the outcome.</p>;
  return <details><summary>Record call outcome</summary>
    <form action={saveStep}>
      <Keys row={row} kind="result" /><input type="hidden" name="meeting" value={row.meeting} />
      <p>Use fictional notes only. Saved outcomes are final.</p>
      <label>Customer goal<input name="goal" maxLength={400} required /></label>
      <label>Needs, scope and constraints<textarea name="notes" maxLength={1200} rows={3} required /></label>
      <label>Next step<input name="next" maxLength={240} required /></label>
      <label>Outcome<select name="outcome" required defaultValue=""><option value="" disabled>Choose outcome</option>
        <option value="proposal">Proposal requested</option><option value="won">Won</option><option value="lost">Lost</option>
      </select></label>
      <FormSubmit label="Save call summary" pendingLabel="Saving…" />
    </form>
  </details>;
}

function Queue({ rows }: { rows: Row[] }) {
  const work = workList(rows, new Date());
  if (!work.length) return null;
  return <nav className="panel queue" aria-label="Next actions">
    <h2>Next actions · {work.length}</h2>
    <ol>{work.map(item => <li key={item.id}>
      <a href={"#p-" + item.id}>
        <strong>{item.name}</strong><span>{item.title}</span>
        <span className={item.rank===0 ? "due" : ""}>{item.status}
          {"when" in item && <> · <time dateTime={item.when}>{meetingTime(item.when,"Europe/London")} UK</time></>}
        </span>
      </a>
    </li>)}</ol>
  </nav>;
}

function Card({ row }: { row: Row }) {
  return <article className="panel deal" id={"p-" + row.prospectId}>
    <div className="eyebrow">{row.content.research_json.offerName}</div>
    <h3><Link className="primary-link" href={"/prospects/" + row.prospectId}>{row.name} ↗</Link>{row.city && " · " + row.city}</h3>
    <p>“{row.reply}” · Reviewed as positive</p>
    {row.result ? <details><summary>View call brief</summary><Brief row={row} /></details> : <Brief row={row} />}
    <Action row={row} />
    <FollowThrough row={row} />
  </article>;
}

export default async function PipelinePage({ searchParams }: { searchParams: Promise<{ result?: string }> }) {
  if (!mailEnabled()) notFound();
  const board = await pipeline();
  const { result } = await searchParams;
  const message = typeof result === "string" && Object.hasOwn(results, result) ? results[result as keyof typeof results] : null;
  const stages = ["Ready to review", "Awaiting a meeting", "Meeting briefs", "Proposals", "Won", "Lost"];
  return <main className="page-shell pipeline">
    <Link className="back-link" href="/mail-sandbox">← Test inbox</Link> · <Link className="back-link" href="/operations">Operations</Link>
    <div className="page-heading"><div><div className="eyebrow">Local simulation · Sending disabled</div>
      <h1>Meeting pipeline</h1>
      <p>Record fictional meetings and prepare for calls. No invitations, reminders or calendar updates.</p>
    </div></div>
    {message && <div className="notice" role="status">{message}</div>}
    {!board ? <p role="alert">Pipeline unavailable. Check the sandbox workspace, migration 019 and the 100-prospect review limit.</p> : <>
      <Measures metrics={board.metrics} />
      {board.held && <p className="notice warning" role="status">Inbox review pending. Meetings, briefs and decisions are paused until the full inbox check is acknowledged.</p>}
      <Queue rows={board.rows} />
      {!board.held && board.paused > 0 && <p className="notice warning">{board.paused} paused. Check the latest response, suppression and evidence in the inbox before proceeding.</p>}
      {!board.held && !board.paused && !board.rows.length && <p className="empty-state">No active opportunities. Confirm a positive reply in the <Link className="primary-link" href="/mail-sandbox">test inbox</Link> to begin.</p>}
      {stages.map((stage, index) => {
        const rows = board.rows.filter(r => {
          const outcome = r.closed ?? r.result?.outcome;
          const lane = outcome === "lost" ? 5 : outcome === "won" ? 4 : r.result ? 3 : r.meeting ? 2 : r.opportunity ? 1 : 0;
          return lane === index;
        });
        return rows.length ? <section className="lane" key={stage}>
          <h2>{stage} · {rows.length}</h2>
          {rows.map(row => <Card key={row.prospectId} row={row} />)}
        </section> : null;
      })}
    </>}
  </main>;
}
