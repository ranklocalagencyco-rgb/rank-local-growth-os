"use server";

import { requireOwner } from "@/auth/session";
import { createCampaign } from "@/data/crm-writes";

export async function createCampaignAction(formData: FormData): Promise<void> {
  await requireOwner("/campaigns");
  await createCampaign(formData);
}
