"use server";
import { redirect } from "next/navigation";
import { decide, releaseScore } from "@/data/control-writes";
export async function record(form: FormData) {
  const target = form.get("kind")==="plan" ? "/mail-sandbox" :
    ["pause","resume"].includes(String(form.get("kind"))) ? "/operations" : "/pipeline";
  redirect(target+"?result="+await decide(form));
}

export async function retryScore(form: FormData) {
  redirect("/operations?result="+await releaseScore(form));
}
