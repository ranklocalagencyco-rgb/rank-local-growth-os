import { requireOwner } from "@/auth/session";
import { getRuntimeConfig, ProductionMailDisabled } from "@/config/env";
import { getResearch } from "@/data/research";
import { classifyFixture, fixtures, parseMailForm } from "@/mail/sandbox";

export function mailEnabled() {
  let config;
  try {
    config = getRuntimeConfig();
  } catch (error) {
    if (error instanceof ProductionMailDisabled) return false;
    throw error;
  }
  const local = (value: string) => /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(value);
  return config.mailFixtures === "on" && config.appEnv === "local" && config.sendMode === "disabled"
    && local(config.appUrl) && local(config.supabaseUrl ?? "");
}

export const outcomes = {
  saved: "Simulation recorded. No email sent.",
  blocked: "Action blocked. Check the fixture, qualification and current approval.",
  unchanged: "Already recorded. Nothing changed.",
  stopped: "Follow-ups have stopped for this conversation.",
  conflict: "A different follow-up review is already planned.",
  inactive: "A linked campaign has been paused or completed.",
  syncing: "Inbox sync incomplete. Resolve the last page before another simulation.",
  paused: "The owner paused all simulations. Replies and opt-outs remain available.",
  early: "The planned review opens on the due date, weekdays 09:00 to 17:00 UK time.",
  campaign: "The campaign has reached its daily limit.",
  limit: "The workspace has reached its daily limit of ten simulations.",
  unavailable: "Result unconfirmed. Refresh the log before retrying the same action.",
} as const;

export async function recordMail(form: FormData): Promise<keyof typeof outcomes> {
  const owner = await requireOwner("/mail-sandbox");
  const action = parseMailForm(form);
  if (!mailEnabled() || !action) return "blocked";
  try {
    if (action.kind === "first" || action.kind === "follow") {
      const current = await getResearch(action.prospectId);
      if (current.status === "unavailable") return "unavailable";
      if (current.status !== "approved_internal" || current.id !== action.draftId) return "blocked";
    }
    const { data, error } = await owner.client.rpc("record_sandbox_mail", {
      p_workspace_id: owner.workspaceId, p_owner_id: owner.userId, p_prospect_id: action.prospectId,
      p_draft_id: action.draftId, p_kind: action.kind, p_parent_id: "parentId" in action ? action.parentId : null,
      p_fixture: action.kind === "reply" ? action.fixture : null,
      p_intent: action.kind === "reply" ? classifyFixture(fixtures[action.fixture]) : action.kind === "review" ? action.intent : null,
      p_freshness_days: getRuntimeConfig().qualificationFreshnessDays,
    });
    if (error?.code==="P7014") return "syncing";
    if (error?.code==="P7013") return "inactive";
    if (error?.code==="P7010") return "paused";
    if (error?.code==="P7011") return "early";
    if (error?.code==="P7012") return "campaign";
    if (error || !data || !Object.hasOwn(outcomes, data)) return "unavailable";
    return data as keyof typeof outcomes;
  } catch {
    return "unavailable";
  }
}

export async function mailbox() {
  const owner = await requireOwner("/mail-sandbox");
  if (!mailEnabled()) return null;
  const { data, error, count } = await owner.client.from("sandbox_mail_events")
    .select("id,prospect_id,draft_id,event_key,kind,parent_id,intent,created_at", { count: "exact" })
    .eq("workspace_id", owner.workspaceId).order("created_at").order("id").limit(1000);
  // A truncated thread could hide a stop or a prior correction.
  if (error || !data || data.length !== count) return null;
  return data;
}
