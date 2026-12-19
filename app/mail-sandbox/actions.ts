"use server";

import { redirect } from "next/navigation";
import { recordMail } from "@/data/mail-writes";

export async function simulate(form: FormData) {
  const result = await recordMail(form);
  redirect("/mail-sandbox?result=" + result);
}
