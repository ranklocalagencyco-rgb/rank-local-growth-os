import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

import { stableInputHash, type ModelRequest, type ModelRouter } from "@/ai/model-router";
import { deterministicUuid } from "@/domain/deterministic-id";
import { assess, snapshotSchema, utcDate } from "@/qualification/model";

export const RESEARCH_VERSION = "research/v1";
export const PROMPT_VERSION = "first-touch/v1";
const MODEL = "mock-selector/v1";
const id = z.string().uuid();
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const sample = z.number().int().min(1).max(50);
const findingSchema = z.strictObject({
  id, code: z.enum(["no_contact_page_detected", "no_service_pages_detected", "location_pages_missing", "no_localbusiness_schema"]),
  rule_version: z.string(), pages: sample,
});

export const researchSnapshotSchema = z.strictObject({
  qualification: snapshotSchema, revision: digest, finding: findingSchema.nullable(), html_pages: sample.nullable(), previous: z.boolean(),
  draft: z.record(z.string(), z.unknown()).nullable(),
  review: z.strictObject({ draft_id: id, decision: z.enum(["approved_internal", "rejected"]) }).nullable(),
});
export type ResearchSnapshot = z.infer<typeof researchSnapshotSchema>;

const inputSchema = z.strictObject({
  researchVersion: z.literal(RESEARCH_VERSION), promptVersion: z.literal(PROMPT_VERSION), revision: digest,
  score: z.strictObject({ id, version: z.string(), calculated: z.iso.date(), points: z.number().int().min(0).max(100), days: z.number().int().positive() }),
  business: z.strictObject({ id, fit: z.enum(["website", "local_seo"]), checked: z.iso.date(), established: z.enum(["yes", "no", "unknown"]) }),
  verification: z.strictObject({ id, checked: z.iso.date(), state: z.enum(["verified_website", "verified_no_website"]) }),
  audit: z.strictObject({
    id, qualityId: id, calculated: z.iso.date(), quality: z.number().min(0).max(100), checked: z.iso.date(), pages: sample, finding: findingSchema.nullable(),
  }).nullable(),
});
export type ResearchInput = z.infer<typeof inputSchema>;

/** No scraped strings, company names, contacts, URLs, or free-form notes enter the router. */
export function researchInput(state: ResearchSnapshot, now: Date, days: number): ResearchInput | null {
  const row = state.qualification;
  const decision = assess(row, now, days);
  const { review, verification, audit, quality, score } = row;
  if (!decision.saved || !score || !review || !verification) return null;
  const { finding } = state;
  const hasSite = verification.state === "verified_website";
  if (finding && (!hasSite || !audit || finding.rule_version !== audit.rules_version || finding.pages !== state.html_pages)) return null;
  // A successful HTTP response can be non-HTML. Only count evaluated HTML pages.
  if (hasSite && (!audit || !quality || quality.overall_score == null || !audit.completed_at
    || !state.html_pages || state.html_pages > audit.pages_succeeded)) return null;
  if (!hasSite && state.html_pages !== null) return null;
  return inputSchema.parse({
    researchVersion: RESEARCH_VERSION, promptVersion: PROMPT_VERSION, revision: state.revision,
    score: { id: score.id, version: score.score_version, calculated: utcDate(new Date(score.created_at)), points: score.total_score, days },
    business: { id: review.id, fit: review.service_fit, checked: review.observed_on, established: review.established_trading },
    verification: { id: verification.id, state: verification.state, checked: utcDate(new Date(verification.verified_at)) },
    audit: hasSite ? {
      id: audit!.id, qualityId: quality!.id, calculated: utcDate(new Date(quality!.calculated_at)), quality: quality!.overall_score, checked: utcDate(new Date(audit!.completed_at!)),
      pages: state.html_pages, finding,
    } : null,
  });
}

const angles = {
  no_contact_page_detected: {
    subject: "Finding your contact page", observation: "didn’t identify a dedicated contact page",
    context: "A clear contact page gives visitors a place to ask for a quote.",
  },
  no_service_pages_detected: {
    subject: "Showing the services you offer", observation: "didn’t identify a dedicated service page",
    context: "A service page can explain which jobs you take on before someone asks for a quote.",
  },
  location_pages_missing: {
    subject: "Showing the areas you cover", observation: "didn’t identify a page for a specific area you serve",
    context: "An area page can help visitors check whether you cover their town.",
  },
  no_localbusiness_schema: {
    subject: "Helping search tools read your business details", observation: "didn’t detect LocalBusiness structured data",
    context: "This type of label can help search tools read information such as opening hours.",
  },
  reviewed_sample: {
    subject: "A short review of your website", observation: "", context: "A useful next check is how easily visitors can find the services they need.",
  },
  no_owned_website: {
    subject: "A simple website outline", observation: "", context: "A simple page can give people a place to check your services and request a quote.",
  },
} as const;
const offers = {
  first_website: { name: "First website outline", cta: "Would you like a short outline of what to include?" },
  website: { name: "Website review", cta: "Would you like a short website checklist for that?" },
  local_seo: { name: "Local search review", cta: "Would a short checklist for local search be useful?" },
} as const;
const selectionSchema = z.strictObject({
  angle: z.enum(["no_contact_page_detected", "no_service_pages_detected", "location_pages_missing", "no_localbusiness_schema", "reviewed_sample", "no_owned_website"]),
  offer: z.enum(["first_website", "website", "local_seo"]),
  evidenceIds: z.array(id).min(3).max(6),
});

function select(input: ResearchInput): z.infer<typeof selectionSchema> {
  const { audit, business, score, verification } = input;
  if (Boolean(audit) !== (verification.state === "verified_website") || (!audit && business.fit !== "website")) {
    throw new Error("Conflicting evidence");
  }
  return {
    angle: audit ? audit.finding?.code ?? "reviewed_sample" : "no_owned_website",
    offer: audit ? business.fit : "first_website",
    evidenceIds: [business.id, score.id, verification.id, ...(audit ? [audit.id, audit.qualityId] : []),
      ...(audit?.finding ? [audit.finding.id] : [])],
  };
}

/** The only enabled implementation is local and selects keys, never prose. */
class LocalSelector implements ModelRouter {
  async complete<T>(request: ModelRequest) {
    if (request.workflow !== RESEARCH_VERSION || request.schemaName !== PROMPT_VERSION) throw new Error("Unknown recipe");
    const input = inputSchema.parse(request.input);
    return { provider: "local", model: MODEL, inputHash: stableInputHash(input), output: select(input) as T };
  }
}

function dateLabel(day: string) {
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" }).format(new Date(day));
}

// This cue never enters the router. Use only an already verified, canonical DNS
// label, with no path, credentials, IDN escapes or instruction-like fragments.
function siteCue(state: ResearchSnapshot) {
  const { canonical_domain: domain, verification } = state.qualification;
  if (!domain || verification?.state !== "verified_website" || verification.canonical_domain !== domain
    || domain.length > 64 || !/^[a-z][a-z0-9-]{0,46}[a-z0-9](?:\.[a-z]{2,12}){1,2}$/.test(domain)
    || /--|ignore|instruction|prompt|override|password|system|secret|token/.test(domain)) return null;
  return domain;
}

/** One renderer binds every claim, date and number to its source. Rebuild on each read and review. */
export function renderDraft(input: ResearchInput, state: ResearchSnapshot) {
  const choice = select(input);
  const { audit, verification, business, score } = input;
  const angle = angles[choice.angle];
  const offer = offers[choice.offer];
  const domain = audit && siteCue(state);
  const pages = audit && (audit.pages === 1 ? "1 page" : audit.pages + " pages");
  const observation = !audit
    ? `Our website check on ${dateLabel(verification.checked)} didn’t find a website for your business. The check may have missed one.`
    : `Our automated check on ${dateLabel(audit.checked)} covered ${pages} on ${domain ?? "your site"}`
      + (audit.finding ? " and " + angle.observation : "") + ".";
  const strength = business.established === "yes" ? "The owner verified at least three years of trading." : "The owner verified active trading.";
  const summary = business.fit === "website" ? "The owner identified a website service fit." : "The owner identified a local search service fit.";
  const sources = [
    { id: business.id, label: "Owner verification", value: strength + " " + summary, date: business.checked },
    { id: score.id, label: "Opportunity score", value: `${score.points}/100 · ${score.version} · ${score.days}-day window`, date: score.calculated },
    { id: verification.id, label: "Website verification", value: domain ?? (audit ? "Website verified" : "Verified absence of a website"), date: verification.checked },
    ...(audit ? [
      { id: audit.id, label: "Completed website audit", value: pages + " checked", date: audit.checked },
      { id: audit.qualityId, label: "Website quality", value: audit.quality + "/100", date: audit.calculated },
    ] : []),
    ...(audit?.finding ? [{
      id: audit.finding.id, label: "Audit finding", value: `The check ${angle.observation} in ${pages}.`, date: audit.checked,
    }] : []),
  ];
  const claims = [
    { text: strength, evidenceIds: [business.id] },
    { text: summary, evidenceIds: [business.id] },
    { text: observation, evidenceIds: audit ? [verification.id, audit.id, ...(audit.finding ? [audit.finding.id] : [])] : [verification.id] },
  ];
  return {
    score_id: score.id, input_revision: input.revision, input_hash: stableInputHash(input), provider: "local", model: MODEL,
    research_version: RESEARCH_VERSION, prompt_version: PROMPT_VERSION, validation_status: "pass",
    research_json: { ...choice, offerName: offer.name, strength, summary, observation, sources },
    subject: angle.subject, body_text: `Hello,\n\n${observation}\n\n${angle.context}\n\n${offer.cta}\n\nRank Local Agency`,
    claims_json: claims,
  };
}
export type DraftContent = ReturnType<typeof renderDraft>;

export async function generateDraft(input: ResearchInput, state: ResearchSnapshot, router: ModelRouter = new LocalSelector()): Promise<DraftContent> {
  const before = stableInputHash(input);
  const result = await router.complete<unknown>({ workflow: RESEARCH_VERSION, input: structuredClone(input), schemaName: PROMPT_VERSION });
  const decision = selectionSchema.safeParse(result.output);
  if (result.provider !== "local" || result.model !== MODEL || result.inputHash !== before || !decision.success ||
    !isDeepStrictEqual(decision.data, select(input))) throw new Error("Draft evidence could not be validated");
  return renderDraft(input, state);
}

export function draftId(state: ResearchSnapshot) {
  return deterministicUuid("research", JSON.stringify([state.qualification.workspace_id, state.qualification.id, state.revision, RESEARCH_VERSION]));
}

export function matchesDraft(state: ResearchSnapshot, input: ResearchInput): boolean {
  return isDeepStrictEqual(state.draft, { id: draftId(state), ...renderDraft(input, state) });
}
