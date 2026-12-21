import { requireOwner } from "@/auth/session";
import type { ActivityEvent, Campaign, Prospect, ProspectSourceRef } from "@/db/types";
import { isRecordId } from "@/domain/workspaces";

export async function getCampaigns(): Promise<Campaign[]> {
  const { client, workspaceId } = await requireOwner();
  const { data, error } = await client.from("campaigns").select("*").eq("workspace_id", workspaceId).order("created_at", { ascending: false });
  if (error) throw new Error("Unable to load campaigns");
  return data ?? [];
}

export async function getProspects(): Promise<Prospect[]> {
  const { client, workspaceId } = await requireOwner();
  const { data, error } = await client.from("prospects").select("*").eq("workspace_id", workspaceId).order("updated_at", { ascending: false });
  if (error) throw new Error("Unable to load prospects");
  return data ?? [];
}

export async function getProspectDetail(prospectId: string): Promise<{
  prospect: Prospect | null;
  sourceRefs: ProspectSourceRef[];
  activity: ActivityEvent[];
  draftDecided: boolean;
}> {
  const { client, workspaceId } = await requireOwner();
  const missing = { prospect: null, sourceRefs: [], activity: [], draftDecided: false };
  if (!isRecordId(prospectId)) return missing;
  const prospect = await client.from("prospects").select("*").eq("workspace_id", workspaceId).eq("id", prospectId).maybeSingle();
  if (prospect.error) throw new Error("Unable to load prospect");
  if (!prospect.data) return missing;

  const [sourceResult, activityResult, decision] = await Promise.all([
    client.from("prospect_source_refs").select("*").eq("workspace_id", workspaceId).eq("prospect_id", prospectId).order("first_seen_at", { ascending: false }),
    client.from("activity_events").select("*").eq("workspace_id", workspaceId).eq("prospect_id", prospectId).order("created_at", { ascending: false }),
    client.from("prospect_draft_reviews").select("id").eq("workspace_id", workspaceId).eq("prospect_id", prospectId).maybeSingle(),
  ]);
  if (sourceResult.error || activityResult.error || decision.error) throw new Error("Unable to load prospect history");
  return {
    prospect: prospect.data,
    draftDecided: Boolean(decision.data),
    sourceRefs: sourceResult.data ?? [],
    activity: activityResult.data ?? [],
  };
}
