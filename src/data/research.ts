import { requireOwner } from "@/auth/session";
import { getRuntimeConfig } from "@/config/env";
import { isRecordId } from "@/domain/workspaces";
import { OPPORTUNITY_VERSION } from "@/qualification/model";
import {
  draftId, generateDraft, matchesDraft, renderDraft, researchInput, researchSnapshotSchema, RESEARCH_VERSION,
  type DraftContent, type ResearchInput, type ResearchSnapshot,
} from "@/research/model";

type Owner = Awaited<ReturnType<typeof requireOwner>>;
export type ResearchView =
  | { status: "unavailable" | "blocked" | "invalid" | "closed" | "rejected" }
  | { status: "ready"; revision: string; previous: boolean }
  | { status: "pending" | "approved_internal"; revision: string; id: string; content: DraftContent };

type ResearchOperation = "generate" | "approve" | "reject";
export const RESEARCH_MESSAGES = {
  stale: "The underlying evidence changed. Check the latest research before continuing.",
  blocked: "This action is unavailable for the current prospect and decision.",
  unavailable: "The decision could not be confirmed. Refresh to check its current state.",
  unchanged: "The saved decision is unchanged.",
} as const;
type Outcome = keyof typeof RESEARCH_MESSAGES | "saved";

async function snapshot(owner: Owner, prospectId: string) {
  const scope = {
    p_workspace_id: owner.workspaceId, p_prospect_id: prospectId,
    p_freshness_days: getRuntimeConfig().qualificationFreshnessDays,
    p_score_version: OPPORTUNITY_VERSION, p_research_version: RESEARCH_VERSION,
  };
  const { data, error } = await owner.client.rpc("research_snapshot", scope);
  if (error || !Array.isArray(data) || data.length !== 1) throw new Error("Research unavailable");
  const state = researchSnapshotSchema.parse(data[0].snapshot);
  if (state.qualification.workspace_id !== owner.workspaceId || state.qualification.id !== prospectId) {
    throw new Error("Research scope mismatch");
  }
  const input = researchInput(state, new Date(), scope.p_freshness_days);
  return { scope, state, input };
}

function project(state: ResearchSnapshot, input: ResearchInput | null): ResearchView {
  if (!input) return { status: "blocked" };
  const id = draftId(state);
  if (state.review?.decision === "rejected") return { status: "rejected" };
  if (state.review && (state.review.draft_id !== id || !state.draft)) return { status: "closed" };
  if (!state.draft) return { status: "ready", revision: state.revision, previous: state.previous };
  if (!matchesDraft(state, input)) return { status: "invalid" };
  return { status: state.review ? "approved_internal" : "pending", revision: state.revision, id, content: renderDraft(input, state) };
}

/** Never expose a stale saved draft or any unvalidated database text. */
export async function getResearch(prospectId: string): Promise<ResearchView> {
  const owner = await requireOwner("/prospects");
  if (!isRecordId(prospectId)) return { status: "blocked" };
  try {
    const { state, input } = await snapshot(owner, prospectId);
    return project(state, input);
  } catch {
    return { status: "unavailable" };
  }
}

export async function recordResearch(operation: ResearchOperation, form: FormData): Promise<Outcome> {
  const owner = await requireOwner("/prospects");
  const prospectId = form.get("prospectId");
  const keys = operation === "generate" ? ["prospectId", "revision"] : ["prospectId", "revision", "draftId"];
  if (!isRecordId(prospectId) || !["generate", "approve", "reject"].includes(operation)
    || keys.some((key) => form.getAll(key).length !== 1)
    || [...form.keys()].some((key) => !keys.includes(key) && !key.startsWith("$ACTION_"))) return "blocked";
  try {
    const { scope, state, input } = await snapshot(owner, prospectId);
    if (!input) return "blocked";
    if (state.revision !== form.get("revision")) return "stale";
    const screen = project(state, input);
    if (state.review) return "unchanged";
    if (operation === "generate" && screen.status === "pending") return "unchanged";
    let values: DraftContent;
    if (operation === "generate" && screen.status === "ready") values = await generateDraft(input, state);
    else if (operation !== "generate" && screen.status === "pending" && screen.id === form.get("draftId")) values = screen.content;
    else return "blocked";

    const { data, error } = await owner.client.rpc("record_research", {
      ...scope, p_owner_id: owner.userId, p_revision: state.revision, p_draft_id: draftId(state),
      p_operation: operation, p_values: values,
    });
    if (error || !data) return "unavailable";
    if (data === "saved" || data === "stale") return data;
    if (data === "unchanged" || data === "closed") return "unchanged";
    return "blocked";
  } catch {
    return "unavailable";
  }
}
