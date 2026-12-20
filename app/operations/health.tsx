import type { jobHealth } from "@/data/operations";
import { flows } from "@/pipeline/operations";
import { meetingTime } from "@/pipeline/model";
import { FormSubmit } from "@/ui/form-submit";
import { retryScore } from "./actions";

type Health = NonNullable<Awaited<ReturnType<typeof jobHealth>>>;
const uk = (when:string) => meetingTime(when,"Europe/London");

export function HealthPanel({health,canRetry}:{health:Health;canRetry:boolean}) {
  const {flows:jobs,issues,affected} = health;
  return <section className="panel" id="agents">
    <div className="pair"><h2>Agent control centre</h2>
      <strong className={affected?"flag":""}>{affected} {affected===1?"job":"jobs"} to review</strong></div>
    <p>Recorded workflows as of {uk(health.asOf)} UK. Times include queueing. Refresh to check for changes.</p>
    {!jobs.length && <p>No jobs recorded in this workspace.</p>}
    <div className="workflow-grid">
      {jobs.map(j => <article key={j.flow}>
        <h3>{flows[j.flow]}</h3>
        <p>{j.completed} complete · {j.queued} queued · {j.running} running</p>
        <strong className={j.dead+j.failed+j.stale ? "flag" : ""}>
          {j.failed} failed · {j.dead} {j.dead===1?"dead letter":"dead letters"} · {j.stale} {j.stale===1?"stale lock":"stale locks"}
        </strong>
        <small>Last change {uk(j.latest)} UK<br/>Mean time to completion {j.seconds===null?"unavailable":j.seconds+"s"}</small>
      </article>)}
    </div>
    {issues.length>0 && <>
      <h3>Jobs to review</h3>
      <p>Showing the latest {issues.length} of {affected}. Only a delayed local score retry can be brought forward. No worker starts here.</p>
      {issues.map(i=><div className="pair incident" key={i.id}>
        <div><strong>{flows[i.flow]} · {i.stale?"Check worker lock":i.status==="dead_letter"?"Dead letter":"Failed"}</strong>
        <small>Job {i.id} · Attempt {i.attempts} · {uk(i.touched)} UK</small>
        <span>{i.stale?"Confirm the original worker stopped before reclaiming this job.":
          i.status==="dead_letter"?"Review the cause before any manual recovery. Automatic retries have stopped.":
          i.retryAt?"Next attempt due "+uk(i.retryAt)+" UK.":"Check the existing retry schedule before taking action."}</span></div>
        {i.retryAt && canRetry && <form action={retryScore}>
          <input type="hidden" name="job" value={i.id}/><input type="hidden" name="attempt" value={i.attempts}/>
          <input type="hidden" name="due" value={i.retryAt}/>
          <FormSubmit label="Make score retry due now" pendingLabel="Checking job…"/>
        </form>}
      </div>)}
    </>}
  </section>;
}
