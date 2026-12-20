import { requireOwner } from "@/auth/session";
import { isRecordId } from "@/domain/workspaces";
import { DISCOVERY_RUN_JOB } from "@/discovery/jobs";
import { buildSearchUnits } from "@/discovery/search-plan";
import { enqueueJob, RunRequestError } from "@/jobs/queue";
import { createTraceId } from "@/logging/logger";

export class DiscoveryRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DiscoveryRequestError";
  }
}

/** Creates a campaign run and enqueues the durable discovery job. Returns immediately. */
export async function requestDiscoveryRun(campaignId: string, requestId: string = createTraceId()): Promise<{ runId: string; jobId: string; replayed: boolean }> {
  const { client, workspaceId, userId } = await requireOwner();
  if (!isRecordId(campaignId)) throw new DiscoveryRequestError("Campaign not found in this workspace.");
  const campaign = await client.from("campaigns").select("*").eq("workspace_id", workspaceId).eq("id", campaignId).maybeSingle();
  if (campaign.error) throw new Error("Unable to load campaign.");
  if (!campaign.data) throw new DiscoveryRequestError("Campaign not found in this workspace.");

  const units = buildSearchUnits(campaign.data);
  if (units.length === 0) throw new DiscoveryRequestError("Add at least one category and one location to the campaign before running discovery.");

  try {
    const { job, deduplicated } = await enqueueJob(client, {
      workspaceId, ownerId: userId, targetId: campaign.data.id, type: DISCOVERY_RUN_JOB, requestId,
      details: { units: units.length, categories: campaign.data.target_categories, locations: campaign.data.target_locations },
    });
    return { runId: job.payload.campaignRunId as string, jobId: job.id, replayed: deduplicated };
  } catch (error) {
    if (error instanceof RunRequestError && error.code === "P2102") {
      throw new DiscoveryRequestError("A discovery run is already queued or running for this campaign.");
    }
    throw error;
  }
}
