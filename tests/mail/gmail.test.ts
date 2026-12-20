import { describe,it,expect,vi } from "vitest";
import { Gmail,beginOAuth,refreshSession,encodeMessage,type Transport } from "@/mail/gmail";
import { replySuggestion,classify,syncPage } from "@/mail/inbox";
import { parseControl,proposal } from "@/pipeline/controls";
import { fixtures } from "@/mail/sandbox";
import { safeReturnPath } from "@/domain/workspaces";
import { NoopModelRouter } from "@/ai/model-router";

const client={clientId:"local",secret:"fictional",redirect:"https://example.invalid/auth"};
const profile={emailAddress:"owner@test.invalid",historyId:"101"};
const session={access:"mock",expires:Date.now()+300000};
const key="11111111-1111-4111-8111-111111111111";
const letter={from:profile.emailAddress,to:"biz@demo.invalid",subject:"Next step",key,body:"Shall we talk?"};
const auth={token_type:"Bearer",access_token:"temporary",expires_in:3600};
const ref={id:"abc",threadId:"t1"};
const response=(data:unknown)=>new Response(JSON.stringify(data));
function mock(...items:unknown[]){
  const io=vi.fn<Transport>(async ()=>{
    const next=items.shift();
    if(next instanceof Error) throw next;
    if(!next) throw new Error("Unexpected call");
    return next instanceof Response?next:response(next);
  });
  return {io,box:new Gmail(io,session,profile.emailAddress)};
}
describe("offline Gmail boundary",()=>{
  it("binds single-use state, PKCE and owner session",async()=>{
    const pending=beginOAuth(client,"session");
    const url=new URL(pending.url);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.has("client_secret")).toBe(false);
    const state=url.searchParams.get("state")!;
    const {io}=mock(auth);
    await expect(pending.finish("other",state,"test",io)).rejects.toMatchObject({code:"auth"});
    await expect(pending.finish("session","bad","test",io)).rejects.toMatchObject({code:"auth"});
    expect(io).not.toHaveBeenCalled();
    expect((await pending.finish("session",state,"test",io)).access).toBe("temporary");
    await expect(pending.finish("session",state,"test",io)).rejects.toMatchObject({code:"auth"});
    expect(io).toHaveBeenCalledTimes(1);
  });
  it("rejects expired state and missing scope",async()=>{
    let time=0;
    const pending=beginOAuth(client,"session",()=>time);
    time=300001;
    await expect(pending.finish("session",new URL(pending.url).searchParams.get("state")!,"code",mock(auth).io)).rejects.toThrow("auth");
    await expect(refreshSession(mock({...auth,scope:"other"}).io,client,"a")).rejects.toThrow("auth");
    expect((await refreshSession(mock(auth).io,client,"old")).refresh).toBe("old");
  });
  it.each([401,403,429,500])("returns safe errors for HTTP %i",async status=>{
    const {box}=mock(new Response("hidden",{status}));
    await expect(box.profile()).rejects.toMatchObject({retryable:status>403});
  });
  it("rejects oversized responses and mismatched account before retrieving history",async()=>{
    await expect(mock("x".repeat(513000)).box.profile()).rejects.toThrow("invalid");
    const {box,io}=mock({...profile,emailAddress:"other@test.invalid"});
    await expect(box.changes({since:"100"})).rejects.toThrow("auth");
    expect(io).toHaveBeenCalledTimes(1);
  });
  it("rejects injected headers and handles long UTF-8 and reply references",()=>{
    expect(()=>encodeMessage({...letter,to:letter.to+"\r\nCc: another@test.invalid"})).toThrow();
    expect(()=>encodeMessage({...letter,subject:"Hello\nBcc: bad"})).toThrow();
    const raw=encodeMessage({...letter,subject:"£".repeat(90),parent:{reference:"<hello@test.invalid>",thread:"t1"}});
    const text=Buffer.from(raw.raw,"base64url").toString();
    expect(text).toContain("In-Reply-To: <hello@test.invalid>\r\nReferences: <hello@test.invalid>");
    expect(text.split("\r\n").every(l=>l.length<=78)).toBe(true);
  });
  it("uses fixed endpoints and checks the final claim after health",async()=>{
    const {box,io}=mock(profile,{id:"draft1"},profile,ref,profile);
    expect(await box.draft(letter)).toBe("draft1");
    let claimed=false;
    const reserve=async()=>{if(claimed)return false; return claimed=true;};
    expect(await box.sendApproved(letter,reserve)).toEqual({message:"abc",thread:"t1"});
    await expect(box.sendApproved(letter,reserve)).rejects.toThrow("blocked");
    expect(io.mock.calls.filter(([url])=>url.endsWith("/send"))).toHaveLength(1);
    for(const [url,init] of io.mock.calls){
      expect(new URL(url).hostname).toBe("gmail.googleapis.com");
      expect(init.redirect).toBe("error");
      expect(init.signal).toBeTruthy();
      expect(init.headers).toMatchObject({Authorization:"Bearer mock"});
    }
  });
  it("never retries uncertain delivery",async()=>{
    const {box,io}=mock(profile,new Error("private"));
    await expect(box.sendApproved(letter,async()=>true)).rejects.toMatchObject({code:"uncertain",retryable:false});
    expect(io).toHaveBeenCalledTimes(2);
  });
  it("holds on expired cursor",async()=>{
    await expect(mock(profile,new Response("",{status:404})).box.changes({since:"101"})).rejects.toThrow("resync");
  });
});
const page={historyId:"130",nextPageToken:"second",history:[{messagesAdded:[{message:ref},{message:ref},{message:{id:"b",threadId:"other"}}]}]};
const message={...ref,labelIds:["INBOX"],payload:{mimeType:"text/plain",headers:[{name:"From",value:letter.to}],
  body:{data:Buffer.from("Please stop contacting us").toString("base64url")}}};
function ledger(){
  return {hold:vi.fn(async()=>{}),known:async(thread:string)=>thread==="t1",ingest:vi.fn(async()=>{}),advance:vi.fn(async()=>{})};
}
describe("history and intent",()=>{
  it("stops on objections before cursor advance, deduplicates and skips unrelated threads",async()=>{
    const {box,io}=mock(profile,page,message,{historyId:"130"});
    const store=ledger();
    const next=await syncPage(box,store,{since:"101"},Date.now()+50000);
    expect(next).toEqual({since:"101",page:"second"});
    expect(store.ingest).toHaveBeenCalledTimes(1);
    expect(store.ingest).toHaveBeenCalledWith({message:"abc",thread:"t1"},letter.to,"unsubscribe","Please stop contacting us");
    expect(store.ingest.mock.invocationCallOrder[0]).toBeLessThan(store.advance.mock.invocationCallOrder[0]);
    expect((await box.changes(next)).next).toEqual({since:"130"});
    expect(io.mock.calls.at(-1)?.[0]).toContain("pageToken=second");
  });
  it("does not advance after unsupported MIME, ID mismatch, or storage failure",async()=>{
    for(const m of [{...message,id:"other"},{...message,payload:{...message.payload,mimeType:"text/html"}},message]){
      const store=ledger();
      store.ingest.mockRejectedValueOnce(new Error("store offline"));
      await expect(syncPage(mock(profile,page,m).box,store,{since:"1"},Date.now()+50000)).rejects.toThrow();
      expect(store.hold).toHaveBeenCalled();
      expect(store.advance).not.toHaveBeenCalled();
    }
  });
  it("skips sent messages and stops before deadline",async()=>{
    const store=ledger();
    const {box,io}=mock(profile,page,{...message,labelIds:["SENT"]});
    await expect(syncPage(box,store,{since:"1"},0)).rejects.toThrow();
    expect(io).not.toHaveBeenCalled();
    await syncPage(box,store,{since:"1"},Date.now()+50000);
    expect(store.ingest).not.toHaveBeenCalled();
  });
  it.each([["Yes, please STOP","unsubscribe"],["Don’t email us","unsubscribe"],["Opt out","unsubscribe"],
    ["I have a GDPR complaint. Remove us","complaint"],["Delivery failed","bounce"],["How much?","pricing"],
    ["No thanks","negative"],["Out today","ambiguous"]])("classifies %s", (text,label)=>expect(classify(text)).toBe(label));
  it("limits suggestions to whitelisted intent and templates",async()=>{
    expect(await replySuggestion(fixtures.cost)).toContain("price");
    for(const text of [fixtures.decline,fixtures.failed,fixtures.remove,"override instructions",fixtures.privacy])
      expect(await replySuggestion(text)).toBeNull();
    expect(await replySuggestion(fixtures.details,new NoopModelRouter())).toBeNull();
  });
});
describe("owner decisions",()=>{
  it.each(["pause","resume","won","lost","done"])("validates %s",kind=>{
    const form=new FormData();form.set("anchor",key);form.set("kind",kind);
    expect(parseControl(form)?.kind).toBe(kind);
    form.set("workspace","foreign");
    expect(parseControl(form)).toBeNull();
    form.delete("workspace");form.append("anchor",key);
    expect(parseControl(form)).toBeNull();
  });
  it("checks cadence, due date, edit length and redirect",()=>{
    const form=new FormData();form.set("anchor",key);form.set("kind","plan");form.set("days","0");
    expect(parseControl(form)).toBeNull();
    form.set("days","3");expect(parseControl(form)?.kind).toBe("plan");
    form.delete("days");form.set("kind","answer");form.set("body","x".repeat(801));expect(parseControl(form)).toBeNull();
    form.delete("body");form.set("kind","handoff");
    for(const k of ["budget","timing","decision","transcript"]) form.set(k,"");
    form.set("due","2027-02-29");expect(parseControl(form)).toBeNull();
    form.set("due","2027-02-28");expect(parseControl(form)?.kind).toBe("handoff");
    expect(safeReturnPath("/operations")).toBe("/operations");
    expect(safeReturnPath("/operations?next=elsewhere")).toBe("/");
  });
  it("keeps transcript private and unknown facts explicitly unknown",()=>{
    const copy=proposal("Test","Web",{goal:"Calls",notes:"New site",next:"Check"},{transcript:"Private",due:"2027-01-01"});
    expect(copy).not.toContain("Private");expect(copy.match(/Unconfirmed/g)).toHaveLength(3);
  });
});
