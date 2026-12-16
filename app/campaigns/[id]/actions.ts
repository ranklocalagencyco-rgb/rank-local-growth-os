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
  try {
    await requestDiscoveryRun(id);
  } catch (error) {
    const message = error instanceof DiscoveryRequestError ? error.message : "Unable to queue the discovery run.";
    redirect(path + "?" + new URLSearchParams({ error: message }));
  }
  revalidatePath(path);
  redirect(path + "?" + new URLSearchParams({ notice: "Discovery run queued." }));
}

// No manual batch action. Only the separately authenticated worker can process the queue.
