import { requireOwner } from "@/auth/session";
import type { ActivityEvent, Campaign, Prospect, ProspectSourceRef, Suppression } from "@/db/types";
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
  suppressions: Suppression[];
}> {
  const { client, workspaceId } = await requireOwner();
  const missing = { prospect: null, sourceRefs: [], activity: [], suppressions: [] };
  if (!isRecordId(prospectId)) return missing;
  const prospect = await client.from("prospects").select("*").eq("workspace_id", workspaceId).eq("id", prospectId).maybeSingle();
  if (prospect.error) throw new Error("Unable to load prospect");
  if (!prospect.data) return missing;

  const [sourceResult, activityResult, suppressionResult] = await Promise.all([
    client.from("prospect_source_refs").select("*").eq("workspace_id", workspaceId).eq("prospect_id", prospectId).order("first_seen_at", { ascending: false }),
    client.from("activity_events").select("*").eq("workspace_id", workspaceId).eq("prospect_id", prospectId).order("created_at", { ascending: false }),
    client.from("suppressions").select("*").eq("workspace_id", workspaceId).eq("prospect_id", prospectId).order("created_at", { ascending: false }),
  ]);
  if (sourceResult.error || activityResult.error || suppressionResult.error) throw new Error("Unable to load prospect history");
  return {
    prospect: prospect.data,
    sourceRefs: sourceResult.data ?? [],
    activity: activityResult.data ?? [],
    suppressions: suppressionResult.data ?? [],
  };
}
