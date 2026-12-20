import { requireOwner } from "@/auth/session";
import { getRuntimeConfig } from "@/config/env";
import { mailEnabled } from "./mail-writes";
import { getResearch } from "./research";
import { pipeline } from "./pipeline-writes";
import { replySuggestion } from "@/mail/inbox";
import { parseRetry } from "@/pipeline/operations";
import { parseControl } from "@/pipeline/controls";

export async function actionsLog() {
  const owner=await requireOwner("/operations");
  if (!mailEnabled()) return null;
  try {
    const {data,error,count}=await owner.client.from("owner_actions").select("*",{count:"exact"})
    .eq("workspace_id",owner.workspaceId).order("seq",{ascending:false}).limit(1000);
    return !error && data && data.length===count ? data : null;
  } catch { return null; }
}

export async function decide(form: FormData) {
  const owner=await requireOwner("/operations");
  const action=parseControl(form);
  if(!mailEnabled()||!action) return "blocked";
  const {kind,anchor,...values}=action;
  try {
    if(kind==="plan") {
      const {data,error}=await owner.client.from("sandbox_mail_events").select("prospect_id,draft_id")
        .eq("workspace_id",owner.workspaceId).eq("kind","first").eq("id",anchor).maybeSingle();
      if(error||!data) return "blocked";
      const current=await getResearch(data.prospect_id);
      if(current.status!=="approved_internal"||current.id!==data.draft_id) return "blocked";
    }
    if(kind==="answer" || kind==="handoff" || kind==="done" || kind==="won" || kind==="lost") {
      const row=(await pipeline())?.rows.find(r=>r.reviewId===anchor);
      if(!row) return "blocked";
      if(kind==="answer") {
        const original=await replySuggestion(row.reply);
        if(!original || row.result) return "blocked";
        Object.assign(values,{original,model:"reply-selector/v1"});
      } else if(row.result?.outcome!=="proposal") return "blocked";
    }
    const {data,error}=await owner.client.rpc("record_owner_action",{
      p_workspace_id:owner.workspaceId,p_owner_id:owner.userId,p_freshness_days:getRuntimeConfig().qualificationFreshnessDays,
      p_kind:kind,p_anchor:anchor||null,p_values:values,
    });
    if (error?.code === "P7014") return "blocked";
    return !error && data && ["saved","blocked","unchanged","conflict"].includes(data)?data:"unavailable";
  } catch { return "unavailable"; }
}

// A failed or oversized analytics query must never hide the stop control.
export async function latestControl() {
  const owner=await requireOwner("/operations");
  if(!mailEnabled()) return null;
  try {
    const {data,error}=await owner.client.from("owner_actions").select("id,kind")
      .eq("workspace_id",owner.workspaceId).in("kind",["pause","resume"])
      .order("seq",{ascending:false}).limit(1);
    return error || !data ? null : {id:data[0]?.id??"",paused:data[0]?.kind==="pause"};
  } catch { return null; }
}

export async function releaseScore(form: FormData) {
  const owner = await requireOwner("/operations");
  const request = parseRetry(form);
  if (!mailEnabled() || !request) return "blocked";
  try {
    const {data,error} = await owner.client.rpc("release_score_retry", {
      p_workspace_id:owner.workspaceId, p_owner_id:owner.userId, p_job:request.job,
      p_attempt:request.attempt, p_due:request.due,
    });
    if (error) return "unavailable";
    return data === "saved" ? "due" : "blocked";
  } catch { return "unavailable"; }
}
