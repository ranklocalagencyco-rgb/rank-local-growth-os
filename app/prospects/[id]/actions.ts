"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

import { AuditRequestError, requestPerformanceAndScore, requestWebsiteAudit } from "@/audit/run";
import { requireOwner } from "@/auth/session";
import { recordResearch } from "@/data/research";
import { recordQualification, type ReviewOperation } from "@/data/qualification";
import { isRecordId } from "@/domain/workspaces";

async function queue(formData: FormData, operation: "audit" | "score"): Promise<never> {
  await requireOwner("/prospects");
  const id = formData.get("prospectId");
  if (!isRecordId(id)) redirect("/prospects");
  const path = "/prospects/" + id;
  let replay = false;
  try {
    const submitted = formData.get(operation === "audit" ? "retryOf" : "auditRunId");
    if (submitted !== null && !isRecordId(submitted)) throw new AuditRequestError("Refresh the prospect before continuing.");
    if (operation === "audit") {
      const requestId = formData.get("requestId");
      if (!isRecordId(requestId)) throw new AuditRequestError("Refresh the prospect before continuing.");
      replay = (await requestWebsiteAudit(id, submitted ?? undefined, requestId)).replayed;
    } else await requestPerformanceAndScore(id, submitted ?? undefined);
  } catch (error) {
    const message = error instanceof AuditRequestError ? error.message : "Unable to confirm this request. Check audit history before trying again.";
    redirect(path + "?" + new URLSearchParams({ error: message }));
  }
  revalidatePath(path);
  const notice = replay ? "Audit request already recorded. Check audit history." : operation === "audit" ? "Website audit queued." : "Audit scoring requested.";
  redirect(path + "?" + new URLSearchParams({ notice }));
}

export async function runWebsiteAuditAction(formData: FormData): Promise<never> {
  return queue(formData, "audit");
}

export async function runPerformanceAndScoreAction(formData: FormData): Promise<never> {
  return queue(formData, "score");
}

async function review(form: FormData, operation: ReviewOperation): Promise<never> {
  await requireOwner("/prospects");
  const id = form.get("prospectId");
  if (!isRecordId(id)) redirect("/prospects");
  const result = await recordQualification(operation, form);
  const path = "/prospects/" + id;
  revalidatePath("/prospects");
  revalidatePath(path);
  redirect(path + "?review=" + result + "#qualification");
}

export async function saveVerificationAction(form: FormData): Promise<never> {
  return review(form, "verify");
}

export async function calculateOpportunityAction(form: FormData): Promise<never> {
  return review(form, "score");
}

export async function suppressProspectAction(form: FormData): Promise<never> {
  return review(form, "suppress");
}

async function research(form: FormData, operation: "generate" | "approve" | "reject"): Promise<never> {
  await requireOwner("/prospects");
  const id = form.get("prospectId");
  if (!isRecordId(id)) redirect("/prospects");
  const result = await recordResearch(operation, form);
  const path = "/prospects/" + id;
  revalidatePath(path);
  redirect(path + (result === "saved" ? "" : "?draft=" + result) + "#research-draft");
}

export async function generateResearchAction(form: FormData): Promise<never> {
  return research(form, "generate");
}

export async function approveResearchAction(form: FormData): Promise<never> {
  return research(form, "approve");
}

export async function rejectResearchAction(form: FormData): Promise<never> {
  return research(form, "reject");
}
