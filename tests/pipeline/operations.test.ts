import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseRetry, readHealth, readOperations } from "@/pipeline/operations";
import { jobHealth, operations } from "@/data/operations";
import { decide, releaseScore } from "@/data/control-writes";
import { uuid, now } from "../qualification/fixture";

const m = vi.hoisted(() => ({owner:vi.fn(), rpc:vi.fn(), enabled:vi.fn()}));
vi.mock("@/auth/session", () => ({requireOwner:m.owner}));
vi.mock("@/data/mail-writes", () => ({mailEnabled:m.enabled}));
vi.mock("@/data/research", () => ({getResearch:vi.fn()}));

const workspace = uuid(1), user = uuid(2), job = uuid(3);
const asOf = now.toISOString(), due = new Date(+now + 60000).toISOString();
const item = {flow:"audit.score",status:"failed",id:job,attempts:1,touched:asOf,stale:false,retryAt:due};
const flow = {flow:item.flow,queued:2,running:1,completed:3,failed:1,dead:0,stale:0,latest:asOf,seconds:20};
const health = {workspace,asOf,touches:2,held:false,paused:false,flows:[flow],issues:[item]};
const cohort = {sent:2,replies:1,meetings:0,won:0};
const snapshot = {workspace,cards:[],metrics:{
  candidates:4,resolved:2,scored:2,audited:1,approved:2,rejected:1,sent:2,replied:1,positive:0,
  opened:0,meetings:0,won:0,lost:0,failedJobs:1,runs:1,usd:0.5,
}};
const report = {
  board:{held:false,snapshot,won:0,lost:0,actions:[]},
  summary:{groups:[],costs:[],auditFailures:0,bounces:0,objections:0,corrections:0},
  cohorts:[{days:7,...cohort},{days:30,...cohort}],answers:1,edits:1,
  plans:[{id:uuid(4),draft_id:uuid(5),due_at:due}],
};
const form = (fields:Record<string,string>={job,attempt:"1",due}) => {
  const data = new FormData();
  for (const [k,v] of Object.entries(fields)) data.append(k,v);
  return data;
};

describe("Operations snapshot", () => {
  it("keeps failures separate from active work", () => {
    expect(readHealth(health,workspace).affected).toBe(1);
    expect(readHealth({...health,flows:[],issues:[]},workspace).affected).toBe(0);
  });
  it("rejects foreign snapshots", () => {
    expect(()=>readHealth(health,user)).toThrow();
    expect(()=>readOperations(report,user,now,90)).toThrow();
  });
  it("rejects truncated incident lists and duplicate types", () => {
    expect(()=>readHealth({...health,issues:[]},workspace)).toThrow();
    expect(()=>readHealth({...health,flows:[flow,flow]},workspace)).toThrow();
  });
  it.each([{payload:{}},{last_error:"secret"},{retryAt:asOf},{status:"dead_letter"},{stale:true},{attempts:0}])(
    "rejects unsafe incident data %o", fields => {
      expect(()=>readHealth({...health,issues:[{...item,...fields}]},workspace)).toThrow();
    });
  it("does not offer provider retries", () => {
    const change={flow:"audit.performance"};
    expect(()=>readHealth({...health,flows:[{...flow,...change}],issues:[{...item,...change}]},workspace)).toThrow();
  });
  it("projects plans and edits without returning the private board", () => {
    const result=readOperations(report,workspace,now,90);
    expect(result.queue[0].href).toBe("/mail-sandbox#thread-"+uuid(5));
    expect(result.edits).toBe(1);
    expect(result).not.toHaveProperty("board");
  });
  it("rejects inconsistent window counts, excess edits and held plans", () => {
    const read=(patch:object)=>readOperations({...report,...patch},workspace,now,90);
    expect(()=>read({cohorts:[{days:7,...cohort,sent:3},report.cohorts[1]]})).toThrow();
    expect(()=>read({edits:2})).toThrow();
    expect(()=>read({board:{...report.board,held:true}})).toThrow();
    expect(()=>read({plans:Array(101).fill(report.plans[0])})).toThrow();
  });
});
describe("Local owner access", () => {
  beforeEach(()=>{
    vi.resetAllMocks();
    m.owner.mockResolvedValue({userId:user,workspaceId:workspace,client:{rpc:m.rpc}});
    m.enabled.mockReturnValue(true);
  });
  it("rejects forged workspace, duplicate key and invalid attempts", () => {
    const data=form();data.append("job",job);
    expect(parseRetry(data)).toBeNull();
    expect(parseRetry(form({job,attempt:"1",due,workspace}))).toBeNull();
    for (const attempt of ["","0","-1","1.5","1e3"]) expect(parseRetry(form({job,attempt,due}))).toBeNull();
  });
  it("uses only verified scope and the exact retry version", async () => {
    m.rpc.mockResolvedValue({data:"saved"});
    expect(await releaseScore(form())).toBe("due");
    expect(m.rpc).toHaveBeenCalledWith("release_score_retry",{
      p_owner_id:user,p_workspace_id:workspace,p_job:job,p_attempt:1,p_due:due,
    });
  });
  it("keeps the switch independent of an invalid report", async () => {
    m.rpc.mockReturnValueOnce({abortSignal:vi.fn().mockResolvedValue({data:{}})})
      .mockReturnValueOnce({abortSignal:vi.fn().mockResolvedValue({data:health})})
      .mockResolvedValueOnce({data:"saved"});
    expect(await operations()).toBeNull();
    expect((await jobHealth())?.affected).toBe(1);
    expect(await decide(form({kind:"pause",anchor:""}))).toBe("saved");
  });
  describe("bounded dashboard reads", () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it.each(["owner_operations", "owner_health", "both"])("limits the wait for %s", async stalled => {
      const signals = new Map<string, AbortSignal>();
      m.rpc.mockImplementation((name:string) => ({
        abortSignal(signal:AbortSignal) {
          signals.set(name,signal);
          if (stalled==="both" || name===stalled) return new Promise(() => {});
          return Promise.resolve({data:name==="owner_health" ? health : report});
        },
      }));
      const reads = Promise.all([operations(),jobHealth()]);
      await vi.advanceTimersByTimeAsync(1999);
      expect(signals.size).toBe(2);
      expect([...signals.values()].some(signal => signal.aborted)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const [figures,jobs] = await reads;
      expect(!!figures).toBe(stalled==="owner_health");
      expect(jobs?.affected).toBe(stalled==="owner_operations" ? 1 : undefined);
      for (const [name,signal] of signals) expect(signal.aborted).toBe(stalled==="both" || name===stalled);
      expect(vi.getTimerCount()).toBe(0);
      m.rpc.mockResolvedValueOnce({data:"saved"});
      expect(await decide(form({kind:"pause",anchor:""}))).toBe("saved");
    });

    it("propagates owner redirects before starting any timer or lookup", async () => {
      m.owner.mockRejectedValue(new Error("redirect"));
      await expect(operations()).rejects.toThrow("redirect");
      await expect(jobHealth()).rejects.toThrow("redirect");
      expect(m.rpc).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });
  });
  it("handles database holds and unconfirmed mutations", async () => {
    m.rpc.mockResolvedValueOnce({error:{code:"P7014"}}).mockRejectedValueOnce(new Error("lost"));
    expect(await decide(form({kind:"resume",anchor:uuid(6)}))).toBe("blocked");
    expect(await releaseScore(form())).toBe("unavailable");
  });
  it("blocks all lookups and mutations outside the local fixture", async () => {
    m.enabled.mockReturnValue(false);
    expect(await jobHealth()).toBeNull();
    expect(await operations()).toBeNull();
    expect(await releaseScore(form())).toBe("blocked");
    expect(m.rpc).not.toHaveBeenCalled();
  });
});
