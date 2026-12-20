import Link from "next/link";
import { notFound } from "next/navigation";
import { latestControl } from "@/data/control-writes";
import { HealthPanel } from "./health";
import { jobHealth, operations } from "@/data/operations";
import { mailEnabled } from "@/data/mail-writes";
import { results } from "@/data/pipeline-writes";
import { meetingTime, rate } from "@/pipeline/model";
import { record } from "./actions";
import "./view.css";

export default async function Operations({searchParams}:{searchParams:Promise<{result?:string}>}) {
  if(!mailEnabled()) notFound();
  const [data,control,health]=await Promise.all([operations(),latestControl(),jobHealth()]);
  const held = data?.held || health?.held;
  const consistent = health && data && health.held===data.held && control && health.paused===control.paused;
  const messages = {...results,due:"The score retry is due. No worker was started."};
  const paused=control?.paused;
  const {result}=await searchParams;
  return <main className="page-shell ops">
    <nav><Link href="/">Overview</Link><Link href="/mail-sandbox">Test inbox</Link><Link href="/pipeline">Meeting pipeline</Link><a href="#agents">Agent control centre</a></nav>
    <div className="eyebrow">Private workspace · Local simulation</div><h1>Sales operations</h1>
    {result && typeof result==="string" && Object.hasOwn(messages,result) && <p role="status">{messages[result as keyof typeof messages]}</p>}
    {control ? <section className={"panel switcher"+(paused?" warning":"")}>
      <div><h2>{paused?"Simulations paused":"Owner approval required"}</h2>
      <p>Sending disabled · Schedules off{health && <> · {health.touches} of 10 test touches today (UTC)</>}</p></div>
      {(!paused || (consistent && !held)) && <form action={record}><input type="hidden" name="anchor" value={control?.id??""}/>
        <input type="hidden" name="kind" value={paused?"resume":"pause"}/>
        <button type="submit">{paused?"Resume local simulations":"Pause simulations"}</button>
      </form>}
    </section> : <p role="alert">Pause status unavailable. Check database access before continuing.</p>}
    {held && <p role="alert" className="notice warning">Inbox review pending. Check outstanding replies and opt-outs before resuming simulations. Sales tasks are hidden.</p>}
    {health && health.touches>=10 && <p role="alert">Daily simulation limit reached. Incoming replies and objections remain available.</p>}
    {health && data && !consistent && <p role="alert">Control status changed or is unavailable. Refresh before taking action.</p>}
    {data ? <Report data={data} showQueue={!!consistent && !held}/> : <p role="alert">Figures unavailable. Refresh to check again. If this continues, check local migration 020 and workspace limits.</p>}
    {health ? <HealthPanel health={health} canRetry={!!consistent && !paused && !held}/> :
      <p id="agents" role="alert">Job health unavailable. Refresh to check again before resuming.</p>}
  </main>;
}

function Report({data,showQueue}:{showQueue:boolean;data:NonNullable<Awaited<ReturnType<typeof operations>>>}) {
  const {groups,cohorts,costs,funnel:f}=data;
  const alerts=[["Failed jobs including dead letters",f.failedJobs],["Blocked or failed audits",data.auditFailures],["Bounces",data.bounces],["Opt-outs and complaints",data.objections]] as const;
  return <>
    <section className="scoreline" aria-label="All-time conversion">
      {Object.entries({"Replies per first touch":rate(f.replied,f.sent),"Meetings per first touch":rate(f.meetings,f.sent),
        "Won per meeting":rate(f.won,f.meetings),"Lost deals":f.lost}).map(([label,value])=>
        <div key={label}><span>{label}</span><strong>{value}</strong></div>)}
    </section>
    <div className="ops-grid">
      <section className="panel">
        <h2>Sales funnel</h2><p>Distinct prospects · All time</p>
        {[["First touch",f.sent],["Replied",f.replied],["Positive review",f.positive],["Opportunity",f.opened],["Meeting",f.meetings],["Won",f.won]].map(([label,n])=>
          <div key={label} className="bar"><span>{label}</span><meter min={0} max={f.sent||1} value={n} aria-label={String(label)}/><b>{n}</b></div>)}
        <p>Discovery records {f.candidates} · Distinct matches {f.resolved} · Audited {f.audited} · Scored {f.scored}</p>
      </section>
      <section className="panel">
        <h2>Next actions</h2><p>UK time · Manual review</p>
        {!showQueue && <p>Check the control status before reviewing tasks.</p>}
        {showQueue && data.queue.length===0 && <p>No planned reviews or open next steps.</p>}
        {showQueue && data.queue.map(t=><Link className="todo primary-link" href={t.href} key={t.id}>{t.title}
          <small>{Date.parse(t.when)<=Date.now()?"Due · ":""}{meetingTime(t.when,"Europe/London")}</small></Link>)}
        <h3>Exceptions to review</h3>
        {alerts.map(([text,n])=><div key={text} className="pair"><span>{text}</span><strong className={n?"flag":""}>{n}</strong></div>)}
      </section>
    </div>
    <section className="panel"><h2>Conversion by first touch</h2>
      <p>Each row counts distinct prospects first contacted in that window and their outcomes to date. The windows overlap.</p>
      {cohorts.map(c=><div className="segment" key={c.days}><strong>Last {c.days} days</strong>
        <span>{c.sent} {c.sent===1?"first touch":"first touches"}</span><span>{c.replies} {c.replies===1?"reply":"replies"}</span><span>{c.meetings} {c.meetings===1?"meeting":"meetings"}</span>
        <span>{c.won} won</span><b>{rate(c.meetings,c.sent)} to meeting</b></div>)}
    </section>
    <section className="panel"><h2>Conversion by segment</h2>
      <p>Latest recorded score and current town. A prospect can appear in several campaigns and categories. Compare rows separately.</p>
      {["Campaign","Category","Town","Score"].map(d=><details open={d==="Campaign"} key={d}><summary>{d}</summary>
        {groups.filter(g=>g.dimension===d).map(g=><div key={g.label} className="segment">
          <strong>{g.label}</strong><span>{g.prospects} {g.prospects===1?"prospect":"prospects"}</span><span>{g.sent} {g.sent===1?"first touch":"first touches"}</span>
          <span>{g.replies} {g.replies===1?"reply":"replies"}</span><span>{g.meetings} {g.meetings===1?"meeting":"meetings"}</span><span>{g.won} won</span>
          <b>{rate(g.meetings,g.sent)} to meeting</b></div>)}
        {!groups.some(g=>g.dimension===d) && <p>No records yet.</p>}
      </details>)}
    </section>
    <div className="ops-grid">
      <section className="panel"><h2>Discovery spend</h2>
        <p>Recorded USD across {f.runs} {f.runs===1?"run":"runs"}. Unrecorded costs are excluded.</p>
        {costs.map(c=><div className="pair" key={c.provider}><span>{c.provider} · {c.requests} {c.requests===1?"request":"requests"}</span><b>${c.usd.toFixed(6)}</b></div>)}
        {!costs.length && <p>No discovery runs.</p>}
        <p>Recorded spend per distinct match · {f.resolved && f.runs ? "$"+(f.usd/f.resolved).toFixed(6) : "—"}</p>
      </section>
      <section className="panel"><h2>Draft quality</h2>
        <p>{f.approved} {f.approved===1?"first draft":"first drafts"} approved</p>
        <p>{f.rejected} {f.rejected===1?"first draft":"first drafts"} rejected · {rate(f.rejected,f.rejected+f.approved)} of decisions</p>
        <p>Reply edits · {data.edits} of {data.approved} approved</p><p>Classification changes · {data.corrections}</p>
      </section>
    </div>
  </>;
}
