import { AUDIT_CRAWLER_VERSION } from "@/audit/extract";
import { AUDIT_RULES_VERSION } from "@/audit/findings";
import { AUDIT_SCORE_VERSION } from "@/audit/score/rules";
import { WEBSITE_VERIFIER_VERSION } from "@/discovery/website/verify";
import { assess, type Snapshot } from "@/qualification/model";

export const now = new Date("2026-11-08T12:00:00Z");
export const uuid = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");

export function prospect(): Snapshot {
  const site = { website_url: "https://www.example.invalid/", canonical_domain: "example.invalid" };
  const checked = "2026-11-06T12:00:00Z";
  return {
    id: uuid(1), workspace_id: uuid(2), display_name: "Example Ltd", city: null, region: null, postcode: null,
    country_code: "GB", status: "audited", pipeline_stage: "meeting", entity_type: "limited_company", company_number: "01234567",
    ...site, website_state: "verified_website", website_verified_at: checked, has_email: true, has_phone: true,
    identified: true, identity_current: true, suppressed: false, duplicate: false, revision: "a".repeat(64),
    review: {
      id: uuid(3), entity_type: "limited_company", trading_status: "active", established_trading: "unknown", client_status: "prospect",
      service_fit: "website", territory_fit: "inside", contact_route: "both", source_type: "operator",
      source_reference: "EXAMPLE-01", observed_on: "2026-11-07",
    },
    verification: { id: uuid(4), state: "verified_website", ...site, verified_at: checked, verifier_version: WEBSITE_VERIFIER_VERSION },
    audit: {
      id: uuid(5), status: "completed", ...site, completed_at: checked, crawler_version: AUDIT_CRAWLER_VERSION, rules_version: AUDIT_RULES_VERSION,
      pages_succeeded: 4, pages_failed: 0, scope: { frontierRemaining: 0 }, challenged: false,
    },
    quality: {
      id: uuid(6), scoring_version: AUDIT_SCORE_VERSION, overall_score: 80, score_status: "complete", evidence_coverage: 93, calculated_at: checked,
    },
    score: null,
  };
}

export function withScore(row: Snapshot): Snapshot {
  const result = assess(row, now, 90).score!;
  return { ...row, score: {
    id: uuid(7), score_version: result.version, total_score: result.total, freshness_days: 90,
    explanation_json: { contributions: result.contributions }, created_at: now.toISOString(),
  } };
}
