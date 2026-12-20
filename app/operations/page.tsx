import Link from "next/link";
import { notFound } from "next/navigation";
import { latestControl } from "@/data/control-writes";
import { operations } from "@/data/operations";
import { mailEnabled } from "@/data/mail-writes";
import { results } from "@/data/pipeline-writes";
import { meetingTime, rate } from "@/pipeline/model";
import { record } from "./actions";
import "./view.css";

export default async function Operations({searchParams}:{searchParams:Promise<{result?:string}>}) {
  if(!mailEnabled()) notFound();
  const [data,control]=await Promise.all([operations(),latestControl()]);
  const paused=control?.paused;
  const {result}=await searchParams;
  return <main className="page-shell ops">
    <nav><Link href="/">Overview</Link><Link href="/mail-sandbox">Test inbox</Link><Link href="/pipeline">Meeting pipeline</Link></nav>
    <div className="eyebrow">Private workspace · Local simulation</div><h1>Sales operations</h1>
    {result && Object.hasOwn(results,result) && <p role="status">{results[result as keyof typeof results]}</p>}
    {control ? <section className={"panel switcher"+(paused?" warning":"")}>
      <div><h2>{paused?"Simulations paused":"Owner approval required"}</h2>
      <p>Gmail disconnected · Sending disabled · Schedules off</p></div>
      <form action={record}><input type="hidden" name="anchor" value={control?.id??""}/>
        <input type="hidden" name="kind" value={paused?"resume":"pause"}/>
        <button type="submit">{paused?"Resume local simulations":"Pause simulations"}</button>
      </form>
    </section> : <p role="alert">Pause status unavailable. Check database access before continuing.</p>}
    {data ? <Report data={data}/> : <p role="alert">Figures unavailable. Check local migration 019 and workspace limits.</p>}
  </main>;
}

function Report({data}:{data:NonNullable<Awaited<ReturnType<typeof operations>>>}) {
  const {groups,jobs,costs,funnel:f}=data;
  const alerts=[["Failed jobs",f.failedJobs],["Blocked or failed audits",data.auditFailures],["Bounces",data.bounces],["Objections",data.objections]] as const;
  return <>
    <div className="ops-grid">
      <section className="panel">
        <h2>Sales funnel</h2><p>Distinct prospects · All time</p>
        {[["First touch",f.sent],["Replied",f.replied],["Positive review",f.positive],["Opportunity",f.opened],["Meeting",f.meetings],["Won",f.won]].map(([label,n])=>
          <div key={label} className="bar"><span>{label}</span><meter min={0} max={f.sent||1} value={n} aria-label={String(label)}/><b>{n}</b></div>)}
        <p>First touch to meeting · {rate(f.meetings,f.sent)}</p>
      </section>
      <section className="panel">
        <h2>Next actions</h2><p>UK time · Manual review</p>
        {data.queue.length===0 && <p>No planned reviews or open next steps.</p>}
        {data.queue.map(t=><Link className="todo primary-link" href={t.href} key={t.id}>{t.title}
          <small>{Date.parse(t.when)<=Date.now()?"Due · ":""}{meetingTime(t.when,"Europe/London")}</small></Link>)}
        <h3>Exceptions to review</h3>
        {alerts.map(([text,n])=><div key={text} className="pair"><span>{text}</span><strong className={n?"flag":""}>{n}</strong></div>)}
      </section>
    </div>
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
      <section className="panel"><h2>Job health</h2>
        {!jobs.length && <p>No jobs recorded.</p>}
        {jobs.map(j=><div className="task" key={j.type}><strong>{j.type}</strong><p>{j.completed} completed · {j.queued} queued · {j.running} running · {j.failed} failed or dead-lettered</p></div>)}
      </section>
      <section className="panel"><h2>Cost and quality</h2>
        <p>Recorded discovery costs only, in USD.</p>
        {costs.map(c=><div className="pair" key={c.provider}><span>{c.provider} · {c.requests} {c.requests===1?"request":"requests"}</span><b>${c.usd.toFixed(6)}</b></div>)}
        {!costs.length && <p>No discovery runs.</p>}
        <p>{f.rejected} first drafts rejected · {rate(f.rejected,f.rejected+f.approved)} of decisions</p>
        <p>Reply edits · {data.edits} of {data.approved} approved</p><p>Classification changes · {data.corrections}</p>
      </section>
    </div>
  </>;
}
