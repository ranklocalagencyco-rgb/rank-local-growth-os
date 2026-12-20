"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

import { requireOwner } from "@/auth/session";
import { DiscoveryRequestError, requestDiscoveryRun } from "@/discovery/run";
import { isRecordId } from "@/domain/workspaces";

export async function runDiscoveryAction(formData: FormData): Promise<never> {
  await requireOwner("/campaigns");
  const id = formData.get("campaignId");
  if (!isRecordId(id)) redirect("/campaigns");
  const path = "/campaigns/" + id;
  let replay = false;
  try {
    const requestId = formData.get("requestId");
    if (!isRecordId(requestId)) throw new DiscoveryRequestError("Refresh the campaign before continuing.");
    replay = (await requestDiscoveryRun(id, requestId)).replayed;
  } catch (error) {
    const message = error instanceof DiscoveryRequestError ? error.message : "Unable to confirm discovery. Check run history before trying again.";
    redirect(path + "?" + new URLSearchParams({ error: message }));
  }
  revalidatePath(path);
  redirect(path + "?" + new URLSearchParams({ notice: replay ? "Discovery request already recorded. Check run history." : "Discovery run queued." }));
}

// No manual batch action. Only the separately authenticated worker can process the queue.
