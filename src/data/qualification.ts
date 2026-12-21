import { z } from "zod";

import { requireOwner } from "@/auth/session";
import { getRuntimeConfig } from "@/config/env";
import { deterministicUuid } from "@/domain/deterministic-id";
import { isRecordId } from "@/domain/workspaces";
import type { DbClient } from "@/jobs/queue";
import { assess, COMPANY_NUMBER, ENTITY_TYPES, evidenceAge, OPPORTUNITY_VERSION, snapshotSchema, SOURCE_REFERENCE, type AssessedProspect, type Snapshot } from "@/qualification/model";

export class QualificationUnavailable extends Error {
  constructor() {
    super("The verification and suppression checks could not be completed.");
  }
}

type Scope = { client: DbClient; workspaceId: string };

async function page({ client, workspaceId }: Scope, prospectId?: string, after?: string): Promise<Snapshot[]> {
  try {
    const { data, error } = await client.rpc("qualification_snapshot", {
      p_freshness_days: getRuntimeConfig().qualificationFreshnessDays, p_score_version: OPPORTUNITY_VERSION,
      p_workspace_id: workspaceId, ...(prospectId ? { p_prospect_id: prospectId } : {}), ...(after ? { p_after: after } : {}),
    });
    if (error || !Array.isArray(data) || (prospectId && data.length > 1)) throw new QualificationUnavailable();
    let previous = after;
    return data.map(({ snapshot }) => {
      const record = snapshotSchema.parse(snapshot);
      if (record.workspace_id !== workspaceId || (prospectId && record.id !== prospectId) || (previous && previous >= record.id)) throw new QualificationUnavailable();
      previous = record.id;
      return record;
    });
  } catch {
    throw new QualificationUnavailable();
  }
}

// Deliberately stop only on an empty page. PostgREST can impose a row cap below
// the requested page size. Every page checks identities across the whole tenant.
export async function getQualificationQueue(): Promise<AssessedProspect[]> {
  const owner = await requireOwner("/prospects");
  const results: AssessedProspect[] = [];
  const now = new Date();
  const { qualificationFreshnessDays } = getRuntimeConfig();
  let after: string | undefined;
  while (true) {
    const rows = await page(owner, undefined, after);
    if (!rows.length) return results;
    for (const record of rows) results.push({ record, assessment: assess(record, now, qualificationFreshnessDays) });
    after = rows[rows.length - 1].id;
  }
}

export async function getQualification(prospectId: string): Promise<AssessedProspect | null> {
  const owner = await requireOwner("/prospects");
  if (!isRecordId(prospectId)) return null;
  const [record] = await page(owner, prospectId);
  return record ? { record, assessment: assess(record, new Date(), getRuntimeConfig().qualificationFreshnessDays) } : null;
}

const inputSchema = z.object({
  entityType: z.enum(ENTITY_TYPES),
  tradingStatus: z.enum(["active", "inactive", "unknown"]),
  establishedTrading: z.enum(["yes", "no", "unknown"]),
  clientStatus: z.enum(["prospect", "active_client", "unknown"]),
  serviceFit: z.enum(["website", "local_seo", "none", "unknown"]),
  territoryFit: z.enum(["inside", "outside", "unknown"]),
  contactRoute: z.enum(["phone", "email", "both", "none", "unknown"]),
  sourceType: z.enum(["operator", "companies_house"]),
  sourceReference: z.string().trim().regex(SOURCE_REFERENCE),
  observedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  companyNumber: z.string().trim().toUpperCase().refine((value) => !value || COMPANY_NUMBER.test(value)),
});

const businessEmail = z.string().trim().toLowerCase().max(254)
  .regex(/^[a-z0-9_+-]+([.][a-z0-9_+-]+)*@[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?([.][a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*[.][a-z]{2,63}$/)
  .refine((address) => address.split("@")[0].length <= 64);

function field(form: FormData, name: string) {
  const values = form.getAll(name);
  return values.length === 1 && typeof values[0] === "string" ? values[0] : null;
}

export type ReviewOperation = "verify" | "score" | "suppress";
export const MESSAGES = {
  verified: "Business evidence recorded. Check the qualification decision below.",
  fictional: "Use a fictional address ending in .invalid for the test inbox. Nothing was saved.",
  emailInvalid: "Check the business email, select Email or Phone and email, and provide current owner evidence.",
  conflict: "The details match another record or a suppression. Nothing was saved. Review the business identifiers.",
  scored: "Opportunity score saved for internal review.",
  suppressed: "Suppression recorded. Matching business identifiers are excluded from ranking.",
  unchanged: "This decision was already recorded.",
  stale: "The business or its evidence changed. Review the latest details before continuing.",
  blocked: "This decision is unavailable. Check the current qualification and suppression state.",
  invalid: "Check the source, date, company number and selected evidence before saving.",
  confirmation: "Select a reason and confirm the suppression.",
  unavailable: "Unable to confirm this decision. Refresh to check the current state.",
} as const;
export type ReviewMessage = keyof typeof MESSAGES;

/** Uses the verified owner and fresh facts only. Ignore client-supplied scores, actor and workspace. */
export async function recordQualification(operation: ReviewOperation, form: FormData): Promise<ReviewMessage> {
  const owner = await requireOwner("/prospects");
  const prospectId = field(form, "prospectId");
  if (!isRecordId(prospectId)) return "blocked";
  try {
    const [record] = await page(owner, prospectId);
    if (!record) return "blocked";
    if (record.revision !== field(form, "revision")) return "stale";
    if (record.suppressed || record.status === "suppressed") return "blocked";

    const now = new Date();
    let email: string | undefined;
    let values: Record<string, unknown>;
    if (operation === "suppress") {
      const reason = field(form, "reason");
      if ((reason !== "opt_out" && reason !== "do_not_contact") || field(form, "confirmSuppression") !== "yes") return "confirmation";
      values = { reason };
    } else if (record.status === "archived" || record.pipeline_stage === "won") {
      return "blocked";
    } else if (operation === "verify") {
      const input = inputSchema.safeParse(Object.fromEntries(Object.keys(inputSchema.shape).map((key) =>
        [key, form.has(key) ? field(form, key) : key === "companyNumber" ? "" : key === "establishedTrading" ? "unknown" : null])));
      if (!input.success || !Number.isFinite(evidenceAge(input.data.observedOn, now))) return "invalid";
      const { contactRoute, companyNumber } = input.data;
      const raw = form.has("primaryEmail") ? field(form, "primaryEmail") : "";
      if (raw === null) return "emailInvalid";
      if (raw.trim()) {
        const parsed = businessEmail.safeParse(raw);
        if (record.has_email || record.duplicate) return "blocked";
        if (!parsed.success || !["email", "both"].includes(contactRoute) || input.data.sourceType !== "operator"
          || evidenceAge(input.data.observedOn, now) > getRuntimeConfig().qualificationFreshnessDays) return "emailInvalid";
        if (getRuntimeConfig().mailFixtures === "on" && !parsed.data.endsWith(".invalid")) return "fictional";
        email = parsed.data;
      }
      if ((["phone", "both"].includes(contactRoute) && !record.has_phone)
        || (["email", "both"].includes(contactRoute) && !record.has_email && !email)
        || (companyNumber && record.company_number && record.company_number.trim().toUpperCase() !== companyNumber)) return "invalid";
      values = input.data;
    } else if (operation === "score") {
      const decision = assess(record, now, getRuntimeConfig().qualificationFreshnessDays);
      if (decision.outcome !== "qualify" || !decision.score) return "blocked";
      if (decision.saved) return "unchanged";
      values = decision.score;
    } else return "blocked";

    if (email) {
      const id = deterministicUuid("email-verification", JSON.stringify([owner.workspaceId, prospectId, record.revision, email, values]));
      const { data, error } = await owner.client.rpc("record_email_verification", {
        p_workspace_id: owner.workspaceId, p_prospect_id: prospectId, p_owner_id: owner.userId, p_revision: record.revision,
        p_email: email, p_entry_id: id, p_values: values, p_freshness_days: getRuntimeConfig().qualificationFreshnessDays,
      });
      if (error || !data) return "unavailable";
      if (data === "saved") return "verified";
      if (data === "conflict" || data === "stale" || data === "invalid") return data;
      return "blocked";
    }
    const entryId = deterministicUuid("qualification", JSON.stringify([owner.workspaceId, prospectId, operation, record.revision, values]));
    const result = await owner.client.rpc("record_qualification", {
      p_workspace_id: owner.workspaceId, p_prospect_id: prospectId, p_owner_id: owner.userId, p_revision: record.revision,
      p_operation: operation, p_entry_id: entryId, p_values: values,
    });
    if (result.error || !result.data) return "unavailable";
    if (result.data === "saved") return operation === "verify" ? "verified" : operation === "score" ? "scored" : "suppressed";
    if (result.data === "unchanged" || result.data === "stale" || result.data === "invalid") return result.data;
    return "blocked";
  } catch {
    return "unavailable";
  }
}
