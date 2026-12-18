import { describe, expect, it } from "vitest";

import { parseRuntimeConfig } from "@/config/env";
import { assess, evidenceAge, rankProspects, type Snapshot } from "@/qualification/model";
import { now, prospect, uuid, withScore } from "./fixture";

const check = (row: Snapshot) => assess(row, now, 90);
const item = (record: Snapshot) => ({ record, assessment: check(record) });

describe("private opportunity scoring", () => {
  it("uses current complete evidence at 93% coverage, separates quality from gap and traces all five contributions", () => {
    const row = prospect();
    const score = check(row).score!;
    expect(score).toMatchObject({
      version: "opportunity-score/v1", total: 67, freshnessDays: 90,
      components: { commercial_strength: 20, digital_gap: 7, reachability: 15, service_fit: 15, timing: 10 },
    });
    expect(score.contributions.map((c) => c.maximum)).toEqual([25, 35, 15, 15, 10]);
    for (const c of score.contributions) {
      expect(c.evidence.map((e) => e.id)).toEqual(c.component === "digital_gap" ? [uuid(4), uuid(6)] : [uuid(3)]);
      expect(c.evidence.every((e) => e.observedOn && c.rule && c.explanation)).toBe(true);
    }
    row.quality!.overall_score = 20;
    expect(check(row).score).toMatchObject({ total: 88, components: { digital_gap: 28 } });
    row.quality!.overall_score = 100;
    expect(check(row).score?.components.digital_gap).toBe(0);
  });

  it("adds only documented duration and owner-checked routes, with separate unknown and negative reasons", () => {
    const row = prospect();
    expect(check(row).score?.contributions[0].explanation).toContain("unconfirmed");
    row.review!.established_trading = "no";
    expect(check(row).score?.contributions[0]).toMatchObject({ points: 20, explanation: expect.stringContaining("Under three") });
    row.review!.established_trading = "yes";
    row.review!.contact_route = "none";
    expect(check(row).score?.components).toMatchObject({ commercial_strength: 25, reachability: 0 });
    row.review!.contact_route = "phone";
    expect(check(row).score?.components.reachability).toBe(8);
    row.review!.contact_route = "email";
    expect(check(row).score?.components.reachability).toBe(7);
  });

  it("requires genuine website absence and correct fit before awarding the full gap", () => {
    const row = prospect();
    row.audit = row.quality = null;
    row.verification!.state = row.website_state = "likely_no_website";
    expect(check(row).reason).toBe("website_review");
    row.verification!.state = row.website_state = "verified_no_website";
    expect(check(row).reason).toBe("stale_website");
    row.website_url = row.canonical_domain = row.verification!.website_url = row.verification!.canonical_domain = null;
    row.review!.established_trading = "yes";
    expect(check(row).score).toMatchObject({ total: 100, components: { digital_gap: 35 } });
    expect(check(row).score?.contributions[1].evidence).toHaveLength(1);
    row.review!.service_fit = "local_seo";
    expect(check(row).reason).toBe("fit_review");
  });

  it("keeps the configurable evidence window inclusive and uses UTC dates", () => {
    expect(parseRuntimeConfig({ NODE_ENV: "test" }).qualificationFreshnessDays).toBe(90);
    expect(parseRuntimeConfig({ NODE_ENV: "test", QUALIFICATION_FRESHNESS_DAYS: "14" }).qualificationFreshnessDays).toBe(14);
    expect(() => parseRuntimeConfig({ NODE_ENV: "test", QUALIFICATION_FRESHNESS_DAYS: "0" })).toThrow();
    const row = prospect();
    row.review!.observed_on = "2026-08-10";
    expect(check(row).score?.components.timing).toBe(5);
    expect(assess(row, now, 89).reason).toBe("source_review");
    expect(evidenceAge("2026-02-30", now)).toBe(Infinity);
    expect(evidenceAge("2026-11-09", now)).toBe(Infinity);
    expect(evidenceAge("2026-11-07T23:00:00-02:00", now)).toBe(0);
  });

  it("requires current verification even with a saved score, independently of score version and configured policy", () => {
    const row = withScore(prospect());
    expect(check(row).saved).toBe(true);
    expect(assess(row, now, 89).saved).toBe(false);
    row.score!.score_version = "other";
    expect(check(row).saved).toBe(false);
    row.score!.score_version = "opportunity-score/v1";
    row.score!.explanation_json.contributions[0] = { rule: "invented" };
    expect(check(row).saved).toBe(false);
  });

  it("orders current saved results by total, digital gap and ID, excluding blocked and unsaved records", () => {
    const first = prospect();
    first.id = uuid(10);
    first.quality!.overall_score = 60; // +7 gap balances -7 reachability
    first.review!.contact_route = "phone";
    const second = { ...prospect(), id: uuid(11) };
    const third = { ...prospect(), id: uuid(12) };
    const low = prospect();
    low.quality!.overall_score = 100;
    const inputs = [item(withScore(third)), item(withScore(low)), item(withScore(second)), item(withScore(first)),
      item(prospect()), item({ ...withScore(prospect()), suppressed: true })];
    expect(rankProspects(inputs).map((r) => r.record.id)).toEqual([10, 11, 12, 1].map(uuid));
  });
});

describe("exclusions and manual review override an earlier score", () => {
  const cases: [string, (row: Snapshot) => void][] = [
    ["suppressed", (r) => { r.suppressed = true; }],
    ["suppressed", (r) => { r.status = "suppressed"; }],
    ["archived", (r) => { r.status = "archived"; }],
    ["active_client", (r) => { r.pipeline_stage = "won"; }],
    ["active_client", (r) => { r.review!.client_status = "active_client"; }],
    ["inactive", (r) => { r.review!.trading_status = "inactive"; }],
    ["excluded_entity", (r) => { r.entity_type = "sole_trader"; }],
    ["excluded_entity", (r) => { r.entity_type = "unincorporated_partnership"; }],
    ["outside_target", (r) => { r.review!.territory_fit = "outside"; }],
    ["duplicate", (r) => { r.duplicate = true; }],
    ["missing_identity", (r) => { r.identified = false; }],
    ["no_review", (r) => { r.review = null; }],
    ["changed_identity", (r) => { r.identity_current = false; }],
    ["entity_review", (r) => { r.review!.entity_type = r.entity_type = "unknown"; }],
    ["trading_review", (r) => { r.review!.source_type = "companies_house"; }],
    ["trading_review", (r) => { r.review!.trading_status = "unknown"; }],
    ["client_review", (r) => { r.review!.client_status = "unknown"; }],
    ["fit_review", (r) => { r.review!.service_fit = "unknown"; }],
    ["contact_review", (r) => { r.has_phone = false; }],
    ["contact_review", (r) => { r.has_email = false; }],
    ["contact_review", (r) => { r.review!.contact_route = "unknown"; }],
    ["source_review", (r) => { r.review!.observed_on = "2026-01-01"; }],
    ["source_review", (r) => { r.review!.source_reference = ""; }],
    ["website_review", (r) => { r.verification = null; }],
    ["website_review", (r) => { r.verification!.verifier_version = "old"; }],
    ["stale_website", (r) => { r.website_verified_at = "2020-01-01"; }],
    ["stale_website", (r) => { r.website_url = "https://other.invalid"; }],
    ["incomplete_audit", (r) => { r.audit = null; }],
    ["incomplete_audit", (r) => { r.audit!.status = "blocked"; }],
    ["incomplete_audit", (r) => { r.audit!.challenged = true; }],
    ["incomplete_audit", (r) => { r.audit!.pages_failed++; }],
    ["incomplete_audit", (r) => { r.audit!.canonical_domain = "old.invalid"; }],
    ["incomplete_audit", (r) => { r.audit!.scope = { frontierRemaining: 1 }; }],
    ["incomplete_audit", (r) => { r.audit!.crawler_version = "legacy"; }],
    ["incomplete_audit", (r) => { r.audit!.rules_version = "legacy"; }],
    ["insufficient_score", (r) => { r.quality = null; }],
    ["insufficient_score", (r) => { r.quality!.evidence_coverage = 69; }],
    ["insufficient_score", (r) => { r.quality!.score_status = "provisional"; }],
    ["insufficient_score", (r) => { r.quality!.scoring_version = "legacy"; }],
    ["insufficient_score", (r) => { r.quality!.calculated_at = "2020-01-01"; }],
  ];
  it.each(cases)("withholds the score for %s (%#)", (reason, change) => {
    const row = withScore(prospect());
    change(row);
    expect(check(row)).toMatchObject({ reason, score: null, saved: false });
  });
});
