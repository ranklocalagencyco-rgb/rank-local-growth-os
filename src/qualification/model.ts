import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

import { AUDIT_CRAWLER_VERSION } from "@/audit/extract";
import { AUDIT_RULES_VERSION } from "@/audit/findings";
import { AUDIT_SCORE_VERSION, COMPLETE_MIN_COVERAGE } from "@/audit/score/rules";
import { WEBSITE_VERIFIER_VERSION } from "@/discovery/website/verify";
import { isThirdPartyHost, normalizeDomain } from "@/domain/identifiers";

// This version measures suitability for owner review only. No result authorises contact.
export const OPPORTUNITY_VERSION = "opportunity-score/v1";
export const WEIGHTS = { commercial_strength: 25, digital_gap: 35, reachability: 15, service_fit: 15, timing: 10 } as const;
export const ENTITY_TYPES = ["unknown", "limited_company", "llp", "scottish_partnership", "sole_trader", "unincorporated_partnership", "public_body"] as const;
export const SOURCE_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{2,79}$/;
export const COMPANY_NUMBER = /^(?:[A-Z]{2}|[0-9]{2})[0-9]{6}$/;
const id = z.string().uuid();
const nullable = z.string().nullable();
const flag = z.boolean();

// This projection is produced by qualification_snapshot. Missing safety flags or
// malformed nested records fail the read instead of silently removing a block.
export const snapshotSchema = z.object({
  id, workspace_id: id, display_name: z.string(), city: nullable, region: nullable, postcode: nullable,
  country_code: z.string(), status: z.enum(["new", "qualified", "audited", "outreach_ready", "suppressed", "archived"]),
  pipeline_stage: z.enum(["new", "qualified", "opportunity", "meeting", "won", "lost"]),
  entity_type: z.enum(ENTITY_TYPES), company_number: nullable, canonical_domain: nullable,
  website_state: z.enum(["unknown", "unverified", "verified_website", "verified_no_website", "likely_no_website"]),
  website_url: nullable, website_verified_at: nullable,
  has_email: flag, has_phone: flag, suppressed: flag, duplicate: flag, identified: flag, identity_current: flag,
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  review: z.object({
    id, entity_type: z.enum(ENTITY_TYPES), trading_status: z.enum(["active", "inactive", "unknown"]),
    established_trading: z.enum(["yes", "no", "unknown"]),
    client_status: z.enum(["prospect", "active_client", "unknown"]), service_fit: z.enum(["website", "local_seo", "none", "unknown"]),
    territory_fit: z.enum(["inside", "outside", "unknown"]), contact_route: z.enum(["phone", "email", "both", "none", "unknown"]),
    source_type: z.enum(["operator", "companies_house"]), source_reference: z.string(), observed_on: z.string(),
  }).nullable(),
  verification: z.object({
    id, state: z.string(), website_url: nullable, canonical_domain: nullable,
    verifier_version: z.string(), verified_at: z.string(),
  }).nullable(),
  audit: z.object({
    id, status: z.string(), completed_at: nullable, website_url: nullable, canonical_domain: nullable,
    crawler_version: z.string(), rules_version: z.string(), pages_succeeded: z.number().int(), pages_failed: z.number().int(),
    scope: z.unknown(), challenged: flag,
  }).nullable(),
  quality: z.object({
    id, scoring_version: z.string(), overall_score: z.number().nullable(), score_status: z.string(),
    evidence_coverage: z.number(), calculated_at: z.string(),
  }).nullable(),
  score: z.object({
    id, score_version: z.string(), total_score: z.number().int(), freshness_days: z.number().int(),
    explanation_json: z.object({ contributions: z.array(z.unknown()) }), created_at: z.string(),
  }).nullable(),
});
export type Snapshot = z.infer<typeof snapshotSchema>;

export const REASONS = {
  suppressed: "A suppression applies to this business or a matching identifier.",
  archived: "This business is archived.",
  active_client: "This business is an existing client.",
  inactive: "Trading is recorded as inactive.",
  excluded_entity: "Individual businesses and unincorporated partnerships are excluded.",
  outside_target: "The recorded service or territory is outside the target.",
  duplicate: "Another record has a matching business identifier. Resolve the duplicate first.",
  missing_identity: "No stable business identifier is available.",
  no_review: "Record dated business evidence before scoring.",
  changed_identity: "Business details changed after verification. Check them again.",
  entity_review: "Confirm the business is a limited company or LLP.",
  trading_review: "Confirm active trading independently. Registration alone is insufficient.",
  client_review: "Confirm whether this is an existing client.",
  fit_review: "Confirm the service and territory fit.",
  contact_review: "Check the recorded contact route against the current business details.",
  source_review: "Provide a current, dated source reference for the verification.",
  website_review: "A current website check or verified absence of a website is required.",
  stale_website: "The website check is out of date or conflicts with the current site.",
  incomplete_audit: "The latest crawl is missing, blocked, partial or out of date.",
  insufficient_score: "A complete, current website quality score is required.",
  new_score: "Verification is complete. Calculate the opportunity score for owner review.",
  ranked: "Current evidence supports this score for internal review.",
} as const;

type Reason = keyof typeof REASONS;
type Component = keyof typeof WEIGHTS;
type Evidence = { record: "qualification" | "website_verification" | "audit_score"; id: string; observedOn: string };
type Contribution = { component: Component; maximum: number; points: number; rule: string; explanation: string; evidence: Evidence[] };
export type Opportunity = {
  version: string;
  freshnessDays: number;
  total: number;
  components: Record<Component, number>;
  contributions: Contribution[];
};
export type Assessment = {
  outcome: "reject" | "manual_review" | "qualify";
  reason: Reason;
  score: Opportunity | null;
  saved: boolean;
};

export const utcDate = (now: Date) => now.toISOString().slice(0, 10);
export function evidenceAge(value: string | null, now: Date): number {
  if (!value || !/^\d{4}-\d\d-\d\d(?:T|$)/.test(value)) return Infinity;
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || (value.length === 10 && utcDate(parsed) !== value)) return Infinity;
  const days = (Date.parse(utcDate(now)) - Date.parse(utcDate(parsed))) / 86_400_000;
  return days < 0 ? Infinity : days;
}

const reject = (reason: Reason): Assessment => ({ outcome: "reject", reason, score: null, saved: false });
const review = (reason: Reason): Assessment => ({ outcome: "manual_review", reason, score: null, saved: false });

/** Re-evaluate even saved scores. A prior positive decision can never override a new block. */
export function assess(record: Snapshot, now: Date, freshnessDays: number): Assessment {
  const { review: q, verification, audit, quality } = record;
  if (record.suppressed !== false || record.status === "suppressed") return reject("suppressed");
  if (record.status === "archived") return reject("archived");
  if (record.pipeline_stage === "won" || q?.client_status === "active_client") return reject("active_client");
  if (q?.trading_status === "inactive") return reject("inactive");
  if (["sole_trader", "unincorporated_partnership"].includes(record.entity_type)) return reject("excluded_entity");
  if (q?.service_fit === "none" || q?.territory_fit === "outside") return reject("outside_target");
  if (record.duplicate !== false) return review("duplicate");
  if (!record.identified) return review("missing_identity");
  if (!q) return review("no_review");
  if (!record.identity_current || record.entity_type !== q.entity_type) return review("changed_identity");
  if (!["limited_company", "llp"].includes(q.entity_type)) return review("entity_review");
  if (q.trading_status !== "active" || q.source_type !== "operator") return review("trading_review");
  if (q.client_status !== "prospect") return review("client_review");
  if (!["website", "local_seo"].includes(q.service_fit) || q.territory_fit !== "inside" || record.country_code !== "GB") return review("fit_review");
  const phone = q.contact_route === "phone" || q.contact_route === "both";
  const email = q.contact_route === "email" || q.contact_route === "both";
  if (q.contact_route === "unknown" || (phone && !record.has_phone) || (email && !record.has_email)) return review("contact_review");
  const age = evidenceAge(q.observed_on, now);
  if (!Number.isInteger(freshnessDays) || freshnessDays < 1 || freshnessDays > 365 ||
    !SOURCE_REFERENCE.test(q.source_reference.trim()) || age > freshnessDays) return review("source_review");
  const fresh = (date: string | null) => evidenceAge(date, now) <= freshnessDays;
  const noSite = record.website_state === "verified_no_website";
  if (!verification || (!noSite && record.website_state !== "verified_website") ||
    verification.state !== record.website_state || verification.verifier_version !== WEBSITE_VERIFIER_VERSION) return review("website_review");
  if (!fresh(verification.verified_at) || !fresh(record.website_verified_at)) return review("stale_website");

  const business: Evidence = { record: "qualification", id: q.id, observedOn: q.observed_on };
  const digital: Evidence[] = [{ record: "website_verification", id: verification.id, observedOn: utcDate(new Date(verification.verified_at)) }];
  let gap: number = WEIGHTS.digital_gap;
  let explanation = "The website check verified that the business has no website.";
  if (noSite) {
    if (record.website_url || record.canonical_domain || verification.website_url || verification.canonical_domain) return review("stale_website");
    if (q.service_fit !== "website") return review("fit_review");
  } else {
    const domain = normalizeDomain(record.website_url);
    if (!domain || isThirdPartyHost(domain) || [record.canonical_domain, verification.canonical_domain, verification.website_url]
      .some((value) => normalizeDomain(value) !== domain)) return review("stale_website");
    const scope = audit?.scope as { frontierRemaining?: unknown; stoppedForChallenges?: unknown } | null;
    if (!audit || audit.status !== "completed" || audit.pages_succeeded < 1 || audit.pages_failed > 0 || audit.challenged ||
      scope?.stoppedForChallenges || scope?.frontierRemaining !== 0 || audit.crawler_version !== AUDIT_CRAWLER_VERSION ||
      audit.rules_version !== AUDIT_RULES_VERSION || !fresh(audit.completed_at) ||
      normalizeDomain(audit.canonical_domain) !== domain || normalizeDomain(audit.website_url) !== domain) return review("incomplete_audit");
    if (!quality || quality.score_status !== "complete" || quality.scoring_version !== AUDIT_SCORE_VERSION ||
      quality.overall_score == null || quality.overall_score < 0 || quality.overall_score > 100 ||
      quality.evidence_coverage < COMPLETE_MIN_COVERAGE * 100 || quality.evidence_coverage > 100 || !fresh(quality.calculated_at)) return review("insufficient_score");
    gap = Math.round((100 - quality.overall_score) * WEIGHTS.digital_gap / 100);
    explanation = "Website quality " + quality.overall_score + "/100. The gap is 35% of the unearned points, rounded.";
    digital.push({ record: "audit_score", id: quality.id, observedOn: utcDate(new Date(quality.calculated_at)) });
  }

  const contributions: Contribution[] = [];
  function add(component: Component, points: number, rule: string, explanation: string, evidence: Evidence[] = [business]) {
    contributions.push({ component, maximum: WEIGHTS[component], points, rule, explanation, evidence });
  }
  const established = q.established_trading === "yes";
  add("commercial_strength", established ? 25 : 20, "active_corporate_trading",
    "Active trading (15) and corporate form (5) checked by the owner. " +
      (established ? "At least three years of trading documented (5)." :
        q.established_trading === "no" ? "Under three years of trading." : "Trading duration unconfirmed."));
  add("digital_gap", gap, noSite ? "confirmed_absence" : "measured_quality_gap", explanation, digital);
  add("reachability", (phone ? 8 : 0) + (email ? 7 : 0), "confirmed_routes",
    q.contact_route === "none" ? "No business contact route was confirmed." :
      "Owner-confirmed business " + (phone && email ? "phone (8) and email (7)." : phone ? "phone (8)." : "email (7)."));
  add("service_fit", 15, "service_territory", (q.service_fit === "website" ? "Website" : "Local SEO") + " service fit (10) and target territory (5).");
  add("timing", age <= 30 ? 10 : 5, "recent_business_check", age <= 30 ? "Business evidence checked in the past 30 days." : "Business check older than 30 days and still in date.");
  const components = Object.fromEntries(contributions.map((c) => [c.component, c.points])) as Record<Component, number>;
  const total = contributions.reduce((sum, c) => sum + c.points, 0);
  const score = { version: OPPORTUNITY_VERSION, freshnessDays, components, contributions, total };
  const stored = record.score;
  const saved = Boolean(stored && stored.score_version === score.version && stored.freshness_days === freshnessDays
    && stored.total_score === total && isDeepStrictEqual(stored.explanation_json.contributions, contributions));
  return { outcome: "qualify", reason: saved ? "ranked" : "new_score", score, saved };
}

export function decisionLabel(assessment: Assessment) {
  if (assessment.reason === "suppressed") return "Suppressed";
  if (assessment.outcome === "reject") return "Excluded";
  if (assessment.outcome === "manual_review") return "Manual review";
  return assessment.saved ? "Ranked" : "Ready to score";
}

export type AssessedProspect = { record: Snapshot; assessment: Assessment };

export function rankProspects(rows: AssessedProspect[]): AssessedProspect[] {
  return rows.filter(({ assessment }) => assessment.outcome === "qualify" && assessment.saved && assessment.score)
    .sort((a, b) => b.assessment.score!.total - a.assessment.score!.total
      || b.assessment.score!.components.digital_gap - a.assessment.score!.components.digital_gap
      || a.record.id.localeCompare(b.record.id, "en"));
}
