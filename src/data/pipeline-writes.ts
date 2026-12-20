import { requireOwner } from "@/auth/session";
import { getRuntimeConfig } from "@/config/env";
import { mailEnabled } from "@/data/mail-writes";
import { getResearch } from "@/data/research";
import { readSalesBoard } from "@/pipeline/sales";
import { parsePipeline } from "@/pipeline/model";

export const results = {
  blocked: "Could not proceed. Check the form, latest reply and qualification.",
  unchanged: "Already recorded. No duplicate created.",
  conflict: "A different record already exists. Review the saved details below.",
  time: "That London time is skipped or occurs twice. Enter the meeting in UTC.",
  future: "Wait until the meeting starts before recording a result.",
  saved: "Saved locally. No message or invitation sent.",
  unavailable: "Save unconfirmed. Refresh to check the record before retrying.",
};

function scope(owner: Awaited<ReturnType<typeof requireOwner>>) {
  return { p_workspace_id: owner.workspaceId, p_owner_id: owner.userId, p_freshness_days: getRuntimeConfig().qualificationFreshnessDays };
}

export async function pipeline() {
  const owner = await requireOwner("/pipeline");
  if (!mailEnabled()) return null;
  try {
    const args = scope(owner);
    const { data, error } = await owner.client.rpc("sandbox_sales_board", args);
    return error || !data ? null : readSalesBoard(data, owner.workspaceId, new Date(), args.p_freshness_days);
  } catch {
    return null;
  }
}

export async function recordPipeline(form: FormData): Promise<keyof typeof results> {
  const owner = await requireOwner("/pipeline");
  const action = parsePipeline(form);
  if (!mailEnabled() || !action) return "blocked";
  const { kind, prospectId, draftId, reviewId, ...values } = action;
  try {
    const current = await getResearch(prospectId);
    if (current.status === "unavailable") return "unavailable";
    if (current.status !== "approved_internal" || current.id !== draftId) return "blocked";
    const { data, error } = await owner.client.rpc("record_sandbox_pipeline", {
      ...scope(owner), p_kind: kind, p_prospect_id: prospectId, p_draft_id: draftId, p_review_id: reviewId, p_values: values,
    });
    if (error || !data || !Object.hasOwn(results, data)) return "unavailable";
    return data as keyof typeof results;
  } catch {
    return "unavailable";
  }
}
