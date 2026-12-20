import "server-only";
import { plainBody } from "./mime";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { MailError, type Session, type MailProvider, type Cursor, type Envelope, type Letter } from "./provider";

// developers.google.com/workspace/gmail/api/reference/rest/v1/users
// Fixed hosts, 25 history records/page, max 50 additions. Quota-based.
// Only synthetic transports are wired. No default fetch, credential store or callback.
export type Transport = (url: string, init: RequestInit) => Promise<Response>;
const api = "https://gmail.googleapis.com/gmail/v1/users/me/";
const tokenUrl = "https://oauth2.googleapis.com/token";
const scopes = ["gmail.readonly","gmail.compose"].map(s => "https://www.googleapis.com/auth/" + s);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const serial = z.string().regex(/^[0-9]{1,30}$/);
const envelope = z.object({ id, threadId: id }).transform(v => ({ message:v.id, thread:v.threadId }));
const address = z.string().email().max(254).regex(/^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+$/);
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new MailError("invalid");
  return result.data;
}
async function json(io: Transport, url: string, init: RequestInit) {
  const signal = AbortSignal.timeout(8000);
  try {
    const response = await io(url, { ...init, redirect:"error", cache:"no-store", credentials:"omit", signal });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404 && url.startsWith(api+"history?")) throw new MailError("resync");
      if (response.status === 429) throw new MailError("quota");
      if ([400,401,403].includes(response.status)) throw new MailError("auth");
      throw new MailError(response.status >= 500 ? "unavailable" : "invalid");
    }
    const stream = response.body?.getReader();
    if (!stream) throw new MailError("invalid");
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const {done,value} = await stream.read();
      if (done) break;
      size += value.length;
      if (size > 512000) { await stream.cancel(); throw new MailError("invalid"); }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch (e) { throw e instanceof MailError ? e : new MailError("unavailable"); }
}

export type Client = { clientId: string; secret: string; redirect: string };
const nonce = () => randomBytes(32).toString("base64url");
async function tokens(io: Transport, client: Client, fields: Record<string,string>, now: number, readOnly = false): Promise<Session> {
  const result = parse(z.object({ access_token:z.string().min(1), refresh_token:z.string().min(1).optional(),
    expires_in:z.number().int().positive(), token_type:z.literal("Bearer"), scope:z.string().optional() }),
    await json(io, tokenUrl, { method:"POST", body:new URLSearchParams({
      client_id:client.clientId, client_secret:client.secret, ...fields,
    }) }));
  if (readOnly && result.scope !== scopes[0]) throw new MailError("auth");
  if (!readOnly && result.scope && scopes.some(s => !result.scope?.split(" ").includes(s))) throw new MailError("auth");
  return { access:result.access_token, refresh:result.refresh_token, expires:now+result.expires_in*1000 };
}
// Separate from the compose-capable synthetic flow. Require an explicit read-only grant.
export function readOnlyConsent(client: Client) {
  const verifier = nonce(), state = nonce();
  const query = new URLSearchParams({
    state, client_id: client.clientId, response_type: "code", access_type: "offline",
    redirect_uri: client.redirect, scope: scopes[0], code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  return { url: "https://accounts.google.com/o/oauth2/v2/auth?" + query, state, verifier };
}
export function readOnlyTokens(io: Transport, client: Client, input: {code:string; verifier:string}|{refresh:string}) {
  return tokens(io, client, "code" in input
    ? {grant_type:"authorization_code", code:input.code, code_verifier:input.verifier, redirect_uri:client.redirect}
    : {grant_type:"refresh_token", refresh_token:input.refresh}, Date.now(), true);
}

export function beginOAuth(client: Client, ownerSession: string, now = Date.now) {
  if (!ownerSession || !client.clientId || !client.secret || !/^https:\/\/[^?#\s]+$/.test(client.redirect)) throw new MailError("auth");
  const verifier = nonce(), state = nonce(), expiry = now()+300000;
  let used = false;
  const query = new URLSearchParams({ state, client_id:client.clientId, response_type:"code",
    access_type:"offline", redirect_uri:client.redirect, scope:scopes.join(" "), code_challenge_method:"S256",
    code_challenge:createHash("sha256").update(verifier).digest("base64url") });
  return {
    url:"https://accounts.google.com/o/oauth2/v2/auth?"+query,
    async finish(session: string, returned: string, code: string, io: Transport) {
      if (used || session !== ownerSession || !code || state !== returned || now()>=expiry) throw new MailError("auth");
      used = true;
      return tokens(io, client, { grant_type:"authorization_code", code, code_verifier:verifier, redirect_uri:client.redirect },now());
    },
  };
}
export async function refreshSession(io: Transport, client: Client, refresh: string) {
  if (!refresh) throw new MailError("auth");
  const next = await tokens(io,client,{ grant_type:"refresh_token",refresh_token:refresh },Date.now());
  return { ...next, refresh:next.refresh ?? refresh };
}
export function encodeMessage(letter: Letter) {
  const {from,to,subject,body,key,parent} = parse(z.strictObject({ from:address, to:address, key:z.string().uuid(),
    subject:z.string().trim().min(1).max(180).regex(/^[^\r\n\0]+$/), body:z.string().trim().min(1).max(16000),
    parent:z.strictObject({ thread:id, reference:z.string().regex(/^<[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+>$/) }).optional() }), letter);
  const words:string[]=[];
  for(const ch of subject) {
    if(!words.length || Buffer.byteLength(words.at(-1)+ch)>42) words.push("");
    words[words.length-1]+=ch;
  }
  const folded=words.map(word=>"=?UTF-8?B?"+Buffer.from(word).toString("base64")+"?=").join("\r\n ");
  const lines = ["From: "+from,"To: "+to,"Subject: "+folded,
    "Message-ID: <"+key+"@"+from.split("@")[1]+">",
    ...parent ? ["In-Reply-To: "+parent.reference,"References: "+parent.reference] : [],
    "MIME-Version: 1.0","Content-Type: text/plain; charset=UTF-8","Content-Transfer-Encoding: base64","",
    Buffer.from(body).toString("base64").match(/.{1,76}/g)!.join("\r\n")];
  return {raw:Buffer.from(lines.join("\r\n")).toString("base64url"),threadId:parent?.thread};
}
export class Gmail implements MailProvider {
  constructor(private io: Transport, private session: Session, private expected: string) { this.session = Object.freeze({...session}); }
  private verified = false;
  private async request(path: string, body?: unknown) {
    if (!this.session.access || !(this.session.expires>Date.now()+10000)) throw new MailError("auth");
    return json(this.io,api+path,{method:body?"POST":"GET",body:body?JSON.stringify(body):undefined,
      headers:{ Authorization:"Bearer "+this.session.access,"Content-Type":"application/json" }});
  }
  async profile() {
    const data = parse(z.object({emailAddress:address,historyId:serial}),await this.request("profile"));
    if (data.emailAddress.toLowerCase()!==this.expected.toLowerCase()) throw new MailError("auth");
    this.verified=true;
    return {address:data.emailAddress,history:data.historyId};
  }
  private async prepare(letter: Letter) {
    const message=encodeMessage(letter);
    if (letter.from.toLowerCase()!==(await this.profile()).address.toLowerCase()) throw new MailError("blocked");
    return message;
  }
  async draft(letter: Letter) {
    const message=await this.prepare(letter);
    try { return parse(z.object({id}),await this.request("drafts",{message})).id; }
    catch { throw new MailError("uncertain"); }
  }
  async sendApproved(letter: Letter, claim: () => Promise<boolean>) {
    const message=await this.prepare(letter);
    if (await claim() !== true) throw new MailError("blocked");
    // Never replay a POST on timeout. Reconcile the deterministic Message-ID first.
    try { return parse(envelope,await this.request("messages/send",message)); }
    catch { throw new MailError("uncertain"); }
  }
  async changes(cursor: Cursor) {
    if(!this.verified) await this.profile();
    const params = new URLSearchParams({startHistoryId:parse(serial,cursor.since),maxResults:"25",historyTypes:"messageAdded"});
    if(cursor.page) params.set("pageToken",parse(z.string().max(2048),cursor.page));
    const result=parse(z.object({historyId:serial,nextPageToken:z.string().min(1).max(2048).optional(),
      history:z.array(z.object({messagesAdded:z.array(z.object({message:envelope})).optional()})).max(25).optional()}),
      await this.request("history?"+params));
    if (BigInt(result.historyId)<BigInt(cursor.since) || (cursor.page && cursor.page===result.nextPageToken))
      throw new MailError("resync");
    const additions=result.history?.flatMap(h=>h.messagesAdded?.map(a=>a.message)??[])??[];
    if(additions.length>50) throw new MailError("resync");
    const added=[...new Map(additions.map(a=>[a.message,a])).values()];
    for (const item of additions) {
      if (added.some(other=>other.message===item.message && other.thread!==item.thread)) throw new MailError("resync");
    }
    return {added,next:result.nextPageToken?{since:cursor.since,page:result.nextPageToken}:{since:result.historyId}};
  }
  async list(page?:string) {
    if (!this.verified) await this.profile();
    const params=new URLSearchParams({maxResults:"25",includeSpamTrash:"true"});
    if (page!==undefined) params.set("pageToken",parse(z.string().min(1).max(2048),page));
    const results=parse(z.object({messages:z.array(envelope).max(25).optional(),
      nextPageToken:z.string().min(1).max(2048).optional()}),await this.request("messages?"+params));
    return {items:results.messages??[],page:results.nextPageToken};
  }
  // Read-only evidence for a lost response. No outcome here authorises a retry.
  async reconcile(letter:Letter):Promise<Envelope|null> {
    encodeMessage(letter);
    const {address:sender}=await this.profile();
    if (letter.from.toLowerCase()!==sender.toLowerCase()) throw new MailError("blocked");
    const reference="<"+letter.key+"@"+letter.from.split("@")[1]+">";
    const params=new URLSearchParams({q:"in:sent rfc822msgid:"+reference,maxResults:"2",includeSpamTrash:"true"});
    const hits=parse(z.object({messages:z.array(envelope).max(2).optional(),nextPageToken:z.string().optional()}),
      await this.request("messages?"+params));
    if(hits.nextPageToken || hits.messages?.length!==1) return null;
    const ref=hits.messages[0];
    const meta=parse(z.object({id,threadId:id,labelIds:z.array(z.string()),payload:z.object({
      headers:z.array(z.object({name:z.string(),value:z.string()}))})}),
      await this.request("messages/"+ref.message+"?format=metadata&metadataHeaders=Message-ID&metadataHeaders=From&metadataHeaders=To"));
    function single(name:string) {
      const values=meta.payload.headers.filter(h=>h.name.toLowerCase()===name);
      return values.length===1 ? values[0].value.trim() : null;
    }
    if(meta.id!==ref.message || meta.threadId!==ref.thread || !meta.labelIds.includes("SENT") ||
       meta.labelIds.includes("DRAFT") || (letter.parent && letter.parent.thread!==ref.thread) ||
       single("message-id")!==reference || single("from")?.toLowerCase()!==sender.toLowerCase() ||
       single("to")?.toLowerCase()!==letter.to.toLowerCase()) return null;
    return ref;
  }
  async read(ref: Envelope) {
    if(!this.verified) await this.profile();
    const m=parse(z.object({id,threadId:id,labelIds:z.array(z.string()),payload:z.object({
      headers:z.array(z.object({name:z.string(),value:z.string()}))}).passthrough()}),
      await this.request("messages/"+parse(id,ref.message)+"?format=full"));
    const sender=m.payload.headers.filter(h=>h.name.toLowerCase()==="from");
    if(sender.length!==1 || !sender[0].value.trim() || m.id!==ref.message || m.threadId!==ref.thread) throw new MailError("invalid");
    return {text:plainBody(m.payload),sender:sender[0].value,
      outgoing:m.labelIds.includes("SENT")||m.labelIds.includes("DRAFT")};
  }
}
