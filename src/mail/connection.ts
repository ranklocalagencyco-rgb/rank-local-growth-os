import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { Gmail, readOnlyConsent, readOnlyTokens, type Client, type Transport } from "./gmail";
import { MailError } from "./provider";

export type Binding = { workspaceId:string; userId:string; stamp:string };
export type Transition = (op:"begin"|"consume"|"verify"|"store"|"load"|"disconnect",
  args:{revision?:string; hash?:string; box?:string}) => Promise<{revision:string; box?:string}>;
const hash = (v:string) => createHash("sha256").update(v).digest("hex");
const pending = z.strictObject({verifier:z.string().length(43), expires:z.number().int()});
const grant = z.strictObject({refresh:z.string().min(1).max(4096)});

// Injected server dependencies only. No endpoint, network default or browser-facing token.
export function mailboxConnection(binding:Binding, transition:Transition, client:Client,
  expected:string, key:Buffer, io:Transport) {
  const target = z.string().email().safeParse(expected);
  const endpoint = URL.canParse(client.redirect) ? new URL(client.redirect) : null;
  if (!target.success || !endpoint || endpoint.protocol!=="https:" || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || !client.clientId || !client.secret || key.length!==32 ||
      !binding.workspaceId || !binding.userId || !binding.stamp) throw new MailError("auth");
  const address=expected.toLowerCase();
  const context = (purpose:"flow"|"grant") => Buffer.from(JSON.stringify([
    "v1",purpose,binding.workspaceId,binding.userId,client.clientId,client.redirect,address,
    purpose==="flow"? binding.stamp : null,
  ]));
  const stateKey = (state:string) => hash(JSON.stringify([binding.stamp,state]));
  function seal(purpose:"flow"|"grant", payload:object) {
    const iv=randomBytes(12);
    const cipher=createCipheriv("aes-256-gcm",key,iv);
    cipher.setAAD(context(purpose));
    const body=Buffer.concat([cipher.update(JSON.stringify(payload),"utf8"),cipher.final()]);
    return "v1."+Buffer.concat([iv,cipher.getAuthTag(),body]).toString("base64url");
  }
  function open(purpose:"flow"|"grant", box?:string):unknown {
    try {
      if (!box || !/^v1\.[A-Za-z0-9_-]{40,8192}$/.test(box)) throw new Error();
      const bytes=Buffer.from(box.slice(3),"base64url");
      const decipher=createDecipheriv("aes-256-gcm",key,bytes.subarray(0,12));
      decipher.setAAD(context(purpose));
      decipher.setAuthTag(bytes.subarray(12,28));
      return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString("utf8"));
    } catch { throw new MailError("auth"); }
  }
  async function verify(revision:string, input:{code:string; verifier:string}|{refresh:string}) {
    const session=await readOnlyTokens(io,client,input);
    const refresh=session.refresh ?? ("refresh" in input ? input.refresh : undefined);
    if (!grant.safeParse({refresh}).success) throw new MailError("auth");
    // Exchange can outlive a logout, disconnect or a newer consent attempt.
    // Recheck immediately before profile I/O and compare again at the write.
    const current=await transition("verify",{revision});
    if (current.revision!==revision) throw new MailError("blocked");
    const profile=await new Gmail(io,session,address).profile();
    const stored=await transition("store",{revision,box:seal("grant",{refresh})});
    const mailbox=new Gmail(async (url,init)=>{
      const live=await transition("load",{});
      if (live.revision!==stored.revision || init.method!=="GET") throw new MailError("blocked");
      return io(url,init);
    },session,address);
    // Never expose the compose methods or the session in this integration.
    return { history:profile.history, changes:mailbox.changes.bind(mailbox), read:mailbox.read.bind(mailbox),
      list:mailbox.list.bind(mailbox), reconcile:mailbox.reconcile.bind(mailbox) };
  }
  return {
    async start() {
      const {url,state,verifier}=readOnlyConsent(client);
      await transition("begin",{hash:stateKey(state),box:seal("flow",{verifier,expires:Date.now()+300000})});
      return url;
    },
    async finish(params:URLSearchParams) {
      const state=params.get("state"), code=params.get("code");
      if (params.has("error") || !state || !/^[A-Za-z0-9_-]{43}$/.test(state) || !code || code.length>4096 ||
          params.getAll("code").length!==1 || params.getAll("state").length!==1) throw new MailError("auth");
      const {revision,box}=await transition("consume",{hash:stateKey(state)});
      const value=pending.safeParse(open("flow",box));
      if (!value.success || value.data.expires<=Date.now()) throw new MailError("auth");
      await verify(revision,{code,verifier:value.data.verifier});
      return {status:"held"} as const;
    },
    async resume() {
      const {revision,box}=await transition("load",{});
      const value=grant.safeParse(open("grant",box));
      if (!value.success) throw new MailError("auth");
      return verify(revision,value.data);
    },
    async disconnect() { await transition("disconnect",{}); },
  };
}
