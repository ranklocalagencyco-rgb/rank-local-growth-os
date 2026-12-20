import "server-only";
import { z } from "zod";
import { requireOwner } from "@/auth/session";
import { fixtures } from "@/mail/sandbox";
import { syncPage } from "@/mail/inbox";
import { MailError, type MailProvider, type Cursor, type Envelope } from "@/mail/provider";
import { mailEnabled } from "./mail-writes";

// No route or cron. This entry point accepts an injected test provider for a
// single bounded page. Real message bodies must never be converted to fixtures.
export async function syncRehearsal(provider: MailProvider, initial: string, deadline: number) {
  const {client,userId,workspaceId}=await requireOwner("/mail-sandbox");
  if(!mailEnabled()) throw new MailError("blocked");
  const {data,error}=await client.from("owner_actions").select("details")
    .eq("workspace_id",workspaceId).in("kind",["sync_hold","sync_cursor"]).order("seq",{ascending:false}).limit(1);
  if(error || !data) throw new MailError("unavailable");
  const cursor=z.strictObject({since:z.string().regex(/^\d{1,30}$/),page:z.string().max(2048).optional()})
    .parse(data[0]?.details??{since:initial});
  async function checkpoint(op:string,next:Cursor|null=null,ref?:Envelope,intent?:string) {
    const {data,error}=await client.rpc("mail_checkpoint",{
      p_workspace_id:workspaceId,p_owner_id:userId,p_op:op,p_cursor:cursor,p_next:next,
      p_thread:ref?.thread??null,p_message:ref?.message??null,p_intent:intent??null,
    });
    if(error || (data!=="saved" && data!=="unchanged")) throw new MailError("blocked");
  }
  return syncPage(provider,{
    hold:()=>checkpoint("hold"),
    async known(thread) {
      if(!z.string().uuid().safeParse(thread).success) return false;
      const {data,error}=await client.from("sandbox_mail_events").select("id")
        .eq("workspace_id",workspaceId).eq("draft_id",thread).eq("kind","first").maybeSingle();
      if(error) throw new MailError("unavailable");
      return !!data;
    },
    async ingest(ref,sender,intent,text) {
      if(!Object.values<string>(fixtures).includes(text)|| !/^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+\.invalid$/.test(sender))
        throw new MailError("blocked");
      await checkpoint("ingest",null,ref,intent);
    },
    advance:(_,next)=>checkpoint("advance",next),
  },cursor,deadline);
}
