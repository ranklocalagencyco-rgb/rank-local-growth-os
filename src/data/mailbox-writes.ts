import "server-only";
import { verifyOwner } from "@/auth/session";
import { createClient } from "../../utils/supabase/server";
import { getRuntimeConfig } from "@/config/env";
import { mailboxConnection, type Transition } from "@/mail/connection";
import type { Client, Transport } from "@/mail/gmail";
import { MailError } from "@/mail/provider";

// Deliberately unregistered. No user-supplied client, address, vault key or transport.
export async function ownerMailbox(client:Client, address:string, key:Buffer, io:Transport) {
  const config=getRuntimeConfig();
  if (config.appEnv!=="local" || config.sendMode!=="disabled" || config.mailFixtures!=="off" ||
      !/^http:\/\/127\.0\.0\.1:\d+$/.test(config.supabaseUrl??"") ||
      !address.endsWith(".invalid") || new URL(client.redirect).hostname!=="example.invalid") throw new MailError("blocked");
  const access=await verifyOwner(await createClient());
  if (access.status!=="owner") throw new MailError("blocked");
  const {workspaceId,userId}=access.owner;
  const transition:Transition=async (op,args)=>{
    const fresh=await verifyOwner(await createClient());
    if (fresh.status!=="owner" || fresh.stamp!==access.stamp || fresh.owner.userId!==userId ||
        fresh.owner.workspaceId!==workspaceId) throw new MailError("blocked");
    const {data,error}=await fresh.owner.client.rpc("mailbox_transition",{
      p_workspace_id:workspaceId,p_owner_id:userId,p_op:op,p_revision:args.revision??null,
      p_hash:args.hash??null,p_box:args.box??null,
    });
    if (error) throw new MailError("unavailable");
    if (!data?.revision) throw new MailError("blocked");
    return data;
  };
  return mailboxConnection({workspaceId,userId,stamp:access.stamp},transition,client,address,key,io);
}
