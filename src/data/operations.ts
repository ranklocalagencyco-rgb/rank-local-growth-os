import { z } from "zod";
import { requireOwner } from "@/auth/session";
import { actionsLog } from "./control-writes";
import { mailEnabled, mailbox } from "./mail-writes";
import { pipeline } from "./pipeline-writes";
import { stopsSequence } from "@/mail/sandbox";

const n=z.number().int().nonnegative();
const summary=z.object({
  groups:z.array(z.object({dimension:z.string(),label:z.string(),prospects:n,sent:n,replies:n,meetings:n,won:n})),
  jobs:z.array(z.object({type:z.string(),queued:n,running:n,completed:n,failed:n})),
  costs:z.array(z.object({provider:z.string(),requests:n,usd:z.number().nonnegative()})),
  auditFailures:n,bounces:n,objections:n,corrections:n,
});
export async function operations() {
  const owner=await requireOwner("/operations");
  if(!mailEnabled()) return null;
  try {
    const [result,log,board,events]=await Promise.all([
      owner.client.rpc("owner_metrics",{p_workspace_id:owner.workspaceId,p_owner_id:owner.userId}),
      actionsLog(),pipeline(),mailbox(),
    ]);
    const parsed=summary.safeParse(result.data);
    if(result.error||!parsed.success||!log||!board||!events) return null;
    const answers=log.filter(a=>a.kind==="answer");
    const open=log.filter(a=>a.kind==="plan" && !events.some(e=>e.prospect_id===a.prospect_id &&
      (e.kind==="follow" || stopsSequence(e.kind,e.intent))));
    const tasks=log.filter(a=>a.kind==="handoff" && board.rows.some(r=>r.prospectId===a.prospect_id)
      && !log.some(done=>done.kind==="done" && done.prospect_id===a.prospect_id));
    const queue=[...open,...tasks].map(a=>({
      id:a.id, when:a.due_at!, title:a.kind==="plan"?"Review follow-up · "+a.draft_id?.slice(0,8):board.rows.find(r=>r.prospectId===a.prospect_id)?.result?.next,
      href:a.kind==="plan"?"/mail-sandbox#thread-"+a.draft_id:"/pipeline#p-"+a.prospect_id,
    })).sort((a,b)=>Date.parse(a.when)-Date.parse(b.when));
    return {...parsed.data,queue,approved:answers.length,edits:answers.filter(a=>a.details.body!==a.details.original).length,
      funnel:{...board.metrics,won:board.metrics.won+log.filter(a=>a.kind==="won").length}};
  } catch { return null; }
}
