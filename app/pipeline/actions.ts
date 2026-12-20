"use server";

import { redirect } from "next/navigation";
import { recordPipeline } from "@/data/pipeline-writes";

export async function saveStep(form: FormData) {
  const result = await recordPipeline(form);
  redirect("/pipeline?result=" + result);
}
