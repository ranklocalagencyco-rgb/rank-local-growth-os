import type { pipeline } from "@/data/pipeline-writes";
import { replySuggestion } from "@/mail/inbox";
import { proposal, type OwnerAction } from "@/pipeline/controls";
import { record } from "../operations/actions";

type Row = NonNullable<Awaited<ReturnType<typeof pipeline>>>["rows"][number];

function Keys({kind,anchor}:{kind:string;anchor:string}) {
  return <><input type="hidden" name="kind" value={kind}/><input type="hidden" name="anchor" value={anchor}/></>;
}
export async function FollowThrough({row,log}:{row:Row;log:OwnerAction[]}) {
  const anchor=row.reviewId;
  const actions=log.filter(a=>a.prospect_id===row.prospectId);
  if(!row.result) {
    const answer=actions.find(a=>a.kind==="answer" && a.anchor===anchor);
    if(answer) return <details><summary>Approved reply · saved locally</summary><p className="copy">{answer.details.body}</p></details>;
    const draft=await replySuggestion(row.reply);
    if(!draft) return null;
    return <details><summary>Review suggested reply</summary>
      <form action={record}><Keys kind="answer" anchor={anchor}/>
        <label>Internal reply draft<textarea name="body" rows={4} required maxLength={800} defaultValue={draft}/></label>
        <p>Local template based on the reviewed response. Check the wording before approval. No email will be sent.</p>
        <button type="submit">Approve reply locally</button>
      </form>
    </details>;
  }
  if(row.result.outcome!=="proposal" || !row.result.goal || !row.result.notes || !row.result.next) return null;
  const handoff=actions.find(a=>a.kind==="handoff");
  if(!handoff) return <details><summary>Prepare proposal brief</summary>
    <form action={record}><Keys kind="handoff" anchor={anchor}/>
      <p>Only add details confirmed on the fictional call. Leave unknowns blank.</p>
      <label>Budget<input name="budget" maxLength={240}/></label>
      <label>Preferred timing<input name="timing" maxLength={240}/></label>
      <label>Who decides?<input name="decision" maxLength={240}/></label>
      <label>Fictional transcript (optional)<textarea name="transcript" rows={4} maxLength={4000}/></label>
      <label>Next step due (UK)<input name="due" type="date" required/></label>
      <button type="submit">Save proposal brief</button>
    </form>
  </details>;
  const outcome=actions.find(a=>a.kind==="won" || a.kind==="lost");
  const done=actions.some(a=>a.kind==="done");
  const brief=proposal(row.name,row.content.research_json.offerName,{goal:row.result.goal,notes:row.result.notes,next:row.result.next},handoff.details);
  return <section className="handoff">
    <h3>Proposal · {outcome?.kind??"in review"}</h3>
    <p className="copy">{brief}</p>
    <a className="primary-link" download={"proposal-"+row.prospectId+".txt"} href={"data:text/plain;charset=utf-8,"+encodeURIComponent(brief)}>Download internal brief ↓</a>
    {handoff.details.transcript && <details><summary>Call transcript</summary><p className="copy">{handoff.details.transcript}</p></details>}
    {done ? <p>Next step completed</p> : <form action={record}><Keys kind="done" anchor={anchor}/><button type="submit">Complete next step</button></form>}
    {!outcome && <form action={record}>
      <input type="hidden" name="anchor" value={anchor}/>
      <label>Final decision<select name="kind" defaultValue="" required><option disabled value="">Choose outcome</option>
        <option value="won">Won</option><option value="lost">Lost</option></select></label>
      <button type="submit">Close opportunity</button>
    </form>}
  </section>;
}
