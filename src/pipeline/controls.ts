import { z } from "zod";

const anchor = z.string().uuid();
const note = (max:number) => z.string().trim().max(max).refine(v=>!v.includes("\0"));
export const detailLabels = {
  problem: "Problem described on the call", scope: "Proposed scope",
  objections: "Objections", exclusions: "Exclusions", assumptions: "Assumptions", risks: "Risks",
};
export const proposalDetails = z.strictObject({
  budget: note(240), timing: note(240), decision: note(240), transcript: note(4000),
  due: z.iso.date().regex(/^20/),
  problem: note(400).optional(), scope: note(400).optional(), objections: note(400).optional(),
  exclusions: note(400).optional(), assumptions: note(400).optional(), risks: note(400).optional(),
});
const commands=z.discriminatedUnion("kind",[
  z.strictObject({kind:z.literal("pause"),anchor:z.union([anchor,z.literal("")])}),
  z.strictObject({kind:z.literal("resume"),anchor}),
  z.strictObject({kind:z.literal("plan"),anchor,days:z.enum(["1","2","3","4","5","7","10"])}),
  z.strictObject({kind:z.literal("answer"),anchor,body:note(800).refine(Boolean)}),
  z.strictObject({kind:z.literal("handoff"),anchor,...proposalDetails.shape}),
  z.strictObject({kind:z.enum(["won","lost","done"]),anchor}),
]);
export function parseControl(form: FormData) {
  const values=[...form].filter(([k])=>!k.startsWith("$ACTION_"));
  if(values.some(([k])=>form.getAll(k).length!==1)) return null;
  const result=commands.safeParse(Object.fromEntries(values));
  return result.success ? result.data : null;
}
export type OwnerAction={
  id:string; workspace_id:string; owner_id:string; prospect_id:string|null; draft_id:string|null;
  seq:number; kind:NonNullable<ReturnType<typeof parseControl>>["kind"]|"sync_hold"|"sync_cursor"|"inbound"; anchor:string|null;
  action_key:string; details:Record<string,string>; due_at:string|null; created_at:string;
};

export function proposal(name:string,offer:string,call:{goal:string;notes:string;next:string},data:Record<string,string>) {
  return ["Rank Local Agency · Internal proposal brief",name,"Service · "+offer,"Goal · "+call.goal,
    "Needs and constraints · "+call.notes,
    ...Object.entries(detailLabels).map(([key,label])=>label+" · "+(data[key]||"Not recorded")),
    "Budget · "+(data.budget||"Unconfirmed"),"Timing · "+(data.timing||"Unconfirmed"),
    "Decision process · "+(data.decision||"Unconfirmed"),"Next step · "+call.next,"Review date · "+data.due,
    "Confirm the scope and price with the owner before preparing a quote."].join("\n\n");
}
