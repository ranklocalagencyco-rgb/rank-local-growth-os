"use server";
import { redirect } from "next/navigation";
import { decide } from "@/data/control-writes";
export async function record(form: FormData) {
  const target = form.get("kind")==="plan" ? "/mail-sandbox" :
    ["pause","resume"].includes(String(form.get("kind"))) ? "/operations" : "/pipeline";
  redirect(target+"?result="+await decide(form));
}
