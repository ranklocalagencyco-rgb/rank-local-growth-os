"use server";

import { requireOwner } from "@/auth/session";
import { createProspect } from "@/data/crm-writes";

export async function createProspectAction(formData: FormData): Promise<void> {
  await requireOwner("/prospects");
  await createProspect(formData);
}
