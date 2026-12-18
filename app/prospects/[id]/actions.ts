"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

import { AuditRequestError, requestPerformanceAndScore, requestWebsiteAudit } from "@/audit/run";
import { requireOwner } from "@/auth/session";
import { isRecordId } from "@/domain/workspaces";

async function queue(formData: FormData, operation: "audit" | "score"): Promise<never> {
  await requireOwner("/prospects");
  const id = formData.get("prospectId");
  if (!isRecordId(id)) redirect("/prospects");
  const path = "/prospects/" + id;
  try {
    const submitted = formData.get(operation === "audit" ? "retryOf" : "auditRunId");
    if (submitted !== null && !isRecordId(submitted)) throw new AuditRequestError("Refresh the prospect before continuing.");
    if (operation === "audit") await requestWebsiteAudit(id, submitted ?? undefined);
    else await requestPerformanceAndScore(id, submitted ?? undefined);
  } catch (error) {
    const message = error instanceof AuditRequestError ? error.message : "Unable to queue this request.";
    redirect(path + "?" + new URLSearchParams({ error: message }));
  }
  revalidatePath(path);
  const notice = operation === "audit" ? "Website audit queued." : "Audit scoring requested.";
  redirect(path + "?" + new URLSearchParams({ notice }));
}

export async function runWebsiteAuditAction(formData: FormData): Promise<never> {
  return queue(formData, "audit");
}

export async function runPerformanceAndScoreAction(formData: FormData): Promise<never> {
  return queue(formData, "score");
}
