import { describe,it,expect,vi } from "vitest";
import { randomBytes } from "node:crypto";
import { mailboxConnection, type Transition } from "@/mail/connection";
import { Gmail, type Transport } from "@/mail/gmail";
import { plainBody } from "@/mail/mime";
import { MailError } from "@/mail/provider";
import { recoverPage, type Position } from "@/mail/recovery";
import { parseRuntimeConfig } from "@/config/env";
import { ownerMailbox } from "@/data/mailbox-writes";

const client={clientId:"client",secret:"mock",redirect:"https://example.invalid/callback"};
const owner={workspaceId:"alpha",userId:"owner",stamp:"session"};
const profile={emailAddress:"owner@alpha.invalid",historyId:"101"};
const token={access_token:"test-access",refresh_token:"test-refresh",token_type:"Bearer",expires_in:3600,
  scope:"https://www.googleapis.com/auth/gmail.readonly"};
const sent={id:"a",threadId:"b"};
const letter={key:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",from:profile.emailAddress,to:"test@client.invalid",subject:"Test",body:"Test"};
const part=(text:string)=>({mimeType:"text/plain",body:{data:Buffer.from(text).toString("base64url")}});
function fake(...responses:unknown[]) {
  const io=vi.fn<Transport>(async ()=>{
    const data=responses.shift();
    if(!data) throw new Error("Unexpected I/O");
    return data instanceof Response ? data : Response.json(data);
  });
  const gmail=new Gmail(io,{access:"test",expires:Date.now()+60000},profile.emailAddress);
  return {io,gmail};
}
function setup(...data:unknown[]) {
  const {io}=fake(...data);
  const key=randomBytes(32);
  let flow:string|undefined, hash:string|undefined, grant:string|undefined;
  let version = 0;
  const transition:Transition=async (op,args)=>{
    if ((op==="verify" || op==="store") && args.revision!==String(version)) throw new MailError("blocked");
    if (["begin","disconnect","store"].includes(op)) version++;
    const revision=String(version);
    if(op==="begin"){grant=undefined;flow=args.box;hash=args.hash;return {revision};}
    if(op==="consume" && flow && hash===args.hash){const box=flow;flow=undefined;return {revision,box};}
    if(op==="verify" && args.revision===revision)return {revision};
    if(op==="store"){grant=args.box;return {revision};}
    if(op==="load" && grant)return {revision,box:grant};
    if(op==="disconnect"){flow=grant=undefined;return {revision};}
    throw new MailError("blocked");
  };
  const connect=(identity=owner,k=key)=>mailboxConnection(identity,transition,client,profile.emailAddress,k,io);
  async function begin(){
    const url=new URL(await connect().start());
    expect(url.searchParams.get("scope")).toBe(token.scope);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.has("client_secret")).toBe(false);
    return new URLSearchParams({state:url.searchParams.get("state")!,code:"fictional"});
  }
  return {io,connect,begin,boxes:()=>[flow,grant]};
}
describe("disconnected owner connection",()=>{
  it("persists across handlers, rotates the sealed grant and removes it on disconnect",async()=>{
    const t=setup(token,profile,{...token,refresh_token:"rotated"},profile);
    const params=await t.begin();
    expect(await t.connect().finish(params)).toEqual({status:"held"});
    const grant=t.boxes()[1];
    expect(grant).toMatch(/^v1\./);
    expect(grant).not.toContain(token.refresh_token);
    expect(grant).not.toContain(token.access_token);
    const read=await t.connect({...owner,stamp:"other"}).resume();
    expect(read.history).toBe("101");
    expect(read).not.toHaveProperty("sendApproved");
    expect(t.boxes()[1]).not.toBe(grant);
    await t.connect().disconnect();
    await expect(read.list()).rejects.toThrow("blocked");
    await expect(t.connect().resume()).rejects.toThrow("blocked");
    expect(t.io).toHaveBeenCalledTimes(4);
  });
  it("rejects cross-session and duplicate query callbacks, consumes exactly once",async()=>{
    const t=setup(token,profile), params=await t.begin();
    await expect(t.connect({...owner,stamp:"other"}).finish(params)).rejects.toThrow();
    await expect(t.connect().finish(new URLSearchParams(params+"&code=other"))).rejects.toThrow();
    expect(t.io).not.toHaveBeenCalled();
    const results=await Promise.allSettled(Array.from({length:16},()=>t.connect().finish(params)));
    expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    expect(t.io).toHaveBeenCalledTimes(2);
  });
  it("binds grant to workspace, owner and key before provider I/O",async()=>{
    const t=setup(token,profile);
    await t.connect().finish(await t.begin());
    for(const other of [t.connect({...owner,workspaceId:"beta"}),t.connect({...owner,userId:"other"}),t.connect(owner,randomBytes(32))]){
      await expect(other.resume()).rejects.toThrow("auth");
    }
    expect(t.io).toHaveBeenCalledTimes(2);
  });
  it.each([{...token,scope:undefined},{...token,scope:token.scope+" extra"},{...token,refresh_token:undefined},token])
  ("rejects incomplete or broad grants and wrong profile",async response=>{
    const t=setup(response,{...profile,emailAddress:"other@alpha.invalid"});
    await expect(t.connect().finish(await t.begin())).rejects.toThrow("auth");
    expect(t.boxes()[1]).toBeUndefined();
  });
  it("fails closed for production and any real account",async()=>{
    for(const env of [{SEND_MODE:"live"},{SEND_MODE:"sandbox"},{MAIL_FIXTURES:"on"}])
      expect(()=>parseRuntimeConfig({NODE_ENV:"production",APP_ENV:"production",...env})).toThrow();
    await expect(ownerMailbox(client,"person@example.com",randomBytes(32),fake().io)).rejects.toThrow("blocked");
  });
});
describe("recovery",()=>{
  it("reads nested plain parts without attachments or HTML",()=>{
    expect(plainBody({mimeType:"multipart/mixed",parts:[{mimeType:"multipart/alternative",
      parts:[part("Stop"),{mimeType:"text/html"}]},{...part("ignored"),filename:"file.txt"}]})).toBe("Stop");
    expect(()=>plainBody({mimeType:"text/html"})).toThrow();
    expect(()=>plainBody({mimeType:"multipart/mixed",parts:Array(33).fill(part("x"))})).toThrow();
    expect(()=>plainBody({mimeType:"text/plain",body:{data:"_w"}})).toThrow();
  });
  it("recovers an expired cursor, survives interrupted ingest, catches up, stays held",async()=>{
    const list={messages:[sent,sent],nextPageToken:"more"};
    const mail={...sent,labelIds:["INBOX"],payload:{...part("Stop"),headers:[{name:"From",value:letter.to}]}};
    const {gmail,io}=fake(profile,new Response(null,{status:404}),list,mail,mail,{}, {historyId:"123"});
    const source={history:(await gmail.profile()).history,list:gmail.list.bind(gmail),changes:gmail.changes.bind(gmail),read:gmail.read.bind(gmail)};
    const seen=new Set<string>();
    let interrupted=true;
    const store={hold:vi.fn(async()=>{}),known:async()=>true,checkpoint:vi.fn(async(_from:Position,_to:Position)=>{}),
      stopAndRecord:async(ref:{message:string})=>{seen.add(ref.message);if(interrupted){interrupted=false;throw Error("lost response");}}};
    const go=(at:Position)=>recoverPage(source,store,at,Date.now()+60000);
    const full=await go({phase:"delta",cursor:{since:"1"}});
    expect(full).toEqual({phase:"full",anchor:"101"});
    await expect(go(full)).rejects.toThrow("lost response");
    expect(store.checkpoint).toHaveBeenCalledTimes(2);
    const queued=store.checkpoint.mock.calls[1][1];
    expect(queued).toEqual({phase:"batch",remaining:[{thread:"b",message:"a"}],after:{...full,page:"more"}});
    const delta=await go(await go(queued));
    expect(delta).toEqual({phase:"delta",cursor:{since:"101"}});
    expect(await go(delta)).toEqual({phase:"review",history:"123"});
    expect(seen.size).toBe(1);
    expect(store.hold).toHaveBeenCalledTimes(5);
    expect(io.mock.calls.every(([,i])=>i.method==="GET")).toBe(true);
  });
  it("refuses cursor regression and conflicting message IDs",async()=>{
    for(const page of [{historyId:"1"},{historyId:"200",history:[{messagesAdded:[{message:sent},{message:{...sent,threadId:"other"}}]}]}])
      await expect(fake(profile,page).gmail.changes({since:"101"})).rejects.toThrow("resync");
  });
  it("reconciles one exact sent envelope and never retries a write",async()=>{
    const info={...sent,labelIds:["SENT"],payload:{headers:[{name:"Message-ID",value:"<"+letter.key+"@alpha.invalid>"},
      {name:"From",value:letter.from},{name:"To",value:letter.to}]}};
    for(const [hits,meta,success] of [[[],info,false],[[sent,sent],info,false],[[sent],{...info,labelIds:["DRAFT"]},false],
      [[sent],{...info,threadId:"other"},false],[[sent],info,true]] as const){
      const {io,gmail}=fake(profile,{messages:hits},meta);
      expect(await gmail.reconcile(letter)).toEqual(success?{message:"a",thread:"b"}:null);
      expect(io.mock.calls.every(([,i])=>i.method==="GET")).toBe(true);
    }
  });
});

describe("Sprint 8 interrupted reads", () => {
  it.each(["disconnect", "replace"] as const)("blocks the profile request after %s during exchange", async action => {
    const t = setup();
    const params = await t.begin();
    t.io.mockImplementationOnce(async () => {
      if (action === "disconnect") await t.connect().disconnect();
      else await t.begin();
      return Response.json(token);
    });
    await expect(t.connect().finish(params)).rejects.toThrow("blocked");
    expect(t.io).toHaveBeenCalledTimes(1);
    expect(t.boxes()[1]).toBeUndefined();
  });
  it("rechecks a refresh after disconnect before fetching a profile", async () => {
    const t = setup(token, profile);
    await t.connect().finish(await t.begin());
    t.io.mockImplementationOnce(async () => {
      await t.connect().disconnect();
      return Response.json(token);
    });
    await expect(t.connect().resume()).rejects.toThrow("blocked");
    expect(t.io).toHaveBeenCalledTimes(3);
    expect(t.boxes()[1]).toBeUndefined();
  });
  it.each(["full","delta"] as const)("resumes a slow %s page without re-listing or losing the last objection", async phase => {
    let now = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const items = Array.from({length:25}, (_,i) => ({message:String(i),thread:"one"}));
      const list = vi.fn(async () => ({items}));
      const changes = vi.fn(async () => ({added:items, next:{since:"105"}}));
      const reads: string[] = [];
      const seen = new Set<string>();
      const source = {history:"101", list, changes, async read(ref:typeof items[number]) {
        now += 1000;
        reads.push(ref.message);
        return {text:ref.message === "24" ? "Please remove me from your list." : "Yes, please send it.",
          outgoing:false, sender:"fictional@example.invalid"};
      }};
      let saved: Position = phase==="full" ? {phase,anchor:"101"} : {phase,cursor:{since:"101"}};
      const store = {
        hold: async (at: Position) => { expect(at).toEqual(saved); },
        known: async () => true,
        stopAndRecord: async (ref:typeof items[number], mail:{text:string}) => {
          if (mail.text.includes("remove")) seen.add(ref.message);
        },
        checkpoint: async (at: Position, next: Position) => {
          expect(at).toEqual(saved);
          saved = structuredClone(next);
        },
      };
      const first = await recoverPage(source,store,structuredClone(saved),now+25000);
      expect(first.phase).toBe("batch");
      expect(reads).toHaveLength(17);
      items.reverse();
      const second = await recoverPage(source,store,structuredClone(saved),now+25000);
      expect(second).toEqual(phase==="full" ? {phase:"delta",cursor:{since:"101"}} : {phase:"review",history:"105"});
      expect(reads).toEqual(Array.from({length:25},(_,i)=>String(i)));
      expect([...seen]).toEqual(["24"]);
      expect(phase==="full" ? list : changes).toHaveBeenCalledTimes(1);
    } finally { clock.mockRestore(); }
  });
  it("rejects conflicting page references before processing anything", async () => {
    const items=[{message:"1",thread:"a"},{message:"1",thread:"b"}];
    const source={history:"1",list:async()=>({items}),changes:vi.fn(),read:vi.fn()};
    const store={hold:vi.fn(),known:vi.fn(),stopAndRecord:vi.fn(),checkpoint:vi.fn()};
    await expect(recoverPage(source,store,{phase:"full",anchor:"1"},Date.now()+20000)).rejects.toThrow("invalid");
    expect(source.read).not.toHaveBeenCalled();
    expect(store.checkpoint).not.toHaveBeenCalled();
  });
});

it("retains an unreadable message while processing a later opt-out on the same page", async () => {
  const items = [{thread:"a",message:"bad"},{thread:"a",message:"stop"}];
  const read = vi.fn(async (ref:typeof items[number]) => {
    if (ref.message==="bad") throw new MailError("invalid");
    return {sender:"test@example.invalid",text:"Please remove me from your list.",outgoing:false};
  });
  const store = {hold:vi.fn(),known:async()=>true,stopAndRecord:vi.fn(),checkpoint:vi.fn()};
  const source = {history:"11",list:async()=>({items}),changes:vi.fn(),read};
  const pending = await recoverPage(source,store,{phase:"full",anchor:"11"},Date.now()+30000);
  expect(pending).toEqual({phase:"batch",remaining:[items[0]],after:{phase:"delta",cursor:{since:"11"}}});
  expect(store.stopAndRecord).toHaveBeenCalledWith(items[1],expect.objectContaining({text:"Please remove me from your list."}));
  expect(store.checkpoint.mock.calls[1][2]).toBe("defer");
  expect(await recoverPage(source,store,pending,Date.now()+30000)).toEqual(pending);
  expect(read).toHaveBeenCalledTimes(3);
});
