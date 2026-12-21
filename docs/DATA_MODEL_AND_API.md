# Rank Local Growth OS — Data Model & API Specification

This document defines the initial logical schema. Exact SQL types/index names can be produced during implementation.

All major tenant-owned tables include `workspace_id`, even though V1 is single-workspace.

---

# 1. Core conventions

Use:

- UUID/ULID primary keys;
- UTC timestamps;
- `created_at`, `updated_at`;
- soft delete only where required;
- immutable event/audit tables;
- JSONB only for provider/raw payloads or genuinely variable structures;
- normalized relational columns for query-critical fields.

Every externally sourced field should be able to answer:

> Where did this value come from, when was it observed, and are we allowed to keep/use it?

---

# 2. Workspace/auth

### Owner and machine access

V1 selects one server-configured `WORKSPACE_ID`. Every business page, server action and data entry point calls `requireOwner`. The Supabase SSR client refreshes the session through middleware. The server verifies the signed claims, confirmed user, matching non-anonymous subject and live session. An exact `workspace_users` lookup must return one active owner for that user and workspace. The restricted `is_active_owner_session` RPC checks the session ID, user, expiry and membership together, including revocation before JWT expiry. If Auth sessions are unavailable, access is denied. Only a Boolean leaves this function. Never expose the Auth schema through the API.

Admin credentials stay on the server. Once authorised, business queries must still constrain workspace and related parents. Creator and requester fields come from the verified user. Reads are uncached outside the current render. Logout invalidates the layout and removes the app's session cookies. Browser Back and Forward trigger a fresh GET. A tab returning to view checks its opaque session fingerprint against the server and discards stale content when access changes.

`GET /api/health` returns only `{"status":"ok"}`. `GET` and `POST /api/jobs/run` use the independent machine bearer credential and return batch counts only. Claimed jobs derive store scope from the job row. A browser cookie or request parameter cannot select that scope. The local manual batch action is removed.

### Atomic run requests (021)

Only the backend service role can execute `enqueue_run_request`. The actions require a signed-in owner. A random form UUID identifies one submission. The server derives a deterministic run ID scoped to job type, workspace, owner and target. Keep the same UUID for transport retries. Calling a request function without a UUID represents a new intent. A newly rendered form also represents a new intent. Check history after an uncertain outcome before starting another run.

PostgreSQL locks the target, compares the campaign lists or verified prospect URL and source domain against the server’s snapshot, then checks active owner membership. One transaction writes the run, job, link, activity and domain event. The job key stays `discovery.run:<runId>` or `audit.run:<runId>` with five or four attempts respectively. Distinct submissions cannot overlap on one target. An exact replay returns the original IDs after checking the link, payload and both events, including after completion. Missing evidence fails closed. A stale or ineligible audit retry is refused. Closing an active parent with a matching dead-letter job and queuing its replacement commit together.

Before any separately approved rollout, pause old writers and workers, take a backup and run the opening read-only block of 021. It checks duplicate active discovery, active or owner-requested runs and runnable root jobs for missing or inconsistent links and missing event pairs. Review exceptions against job history and provider evidence. The migration never repairs historical rows. When authorised, check the CLI dry run against the expected migration list, apply through the usual migration flow and refresh the REST schema cache before opening requests. Keep other launch gates in force. This transaction does not guarantee exactly-once external provider execution.

### Access migration prechecks

Review the following on a disposable copy before requesting any remote change.

- Confirm migrations 001–009, matching Auth and PostgREST environments, a confirmed Auth identity, the intended active owner row and the configured workspace UUID. Verify `auth.sessions` includes `id`, `user_id` and `not_after` and that the restricted function owner can read them. Missing Auth sessions deny access, even with valid-looking claims.
- Count null `campaign_runs.workspace_id` values. Check all 24 links listed in 010 for missing or mismatched workspaces, campaign/run/candidate relationships, prospect/source references and audit/run/page evidence. Verify existing job links belong to the same workspace. The migration deliberately fails on inconsistent links or null campaign workspaces. It does not guess replacements or rewrite records. Resolve any inconsistency through separate review and approval.
- Plan for locks while unique indexes and constraints are validated. Keep the earlier single-column foreign keys and deletion behaviour. Recheck import and integration consumers because browser roles lose business-table privileges. Membership administration requires a separate administrative identity.
- Confirm RLS for the 20 application tables, read-only backend access to workspace definitions and memberships, preserved operational grants and restricted execution of the four application functions. Verify positive and denied reads, writes, report access and revoked-session handling before any rollout. Keep sending, scheduled tasks and workers off while verifying.

## workspaces

```text
id
name
slug
timezone
country_code
send_mode
created_at
updated_at
```

## workspace_users

```text
workspace_id
user_id
role
status
created_at
```

## integrations

```text
id
workspace_id
provider
status
scopes
encrypted_credentials_ref
connected_by
connected_at
last_health_at
metadata
```

---

# 3. Campaigns

## campaigns

```text
id
workspace_id
name
status
country_code
target_categories[]
target_locations[]
website_filter
minimum_score
entity_policy
daily_candidate_cap
daily_send_cap
mailbox_id
sequence_id
approval_mode
settings_json
created_by
created_at
updated_at
```

## campaign_runs

```text
id
campaign_id
status
started_at
finished_at
cursor_json
candidates_seen
prospects_created
qualified_count
error_summary
```

---

# 4. Prospect identity

## prospects

```text
id
workspace_id
display_name
normalized_name
canonical_domain
primary_phone
primary_email
company_number
entity_type
entity_confidence
country_code
region
city
postcode
status
pipeline_stage
owner_user_id
current_opportunity_score
current_score_version
recommended_offer_id
created_at
updated_at
```

Do not treat every discovery-provider field as durable CRM data. Canonical fields should be backed by allowed source records.

## prospect_source_refs

```text
id
prospect_id
provider
external_id
source_url
first_seen_at
last_seen_at
retention_class
metadata
unique(provider, external_id)
```

Examples:
- Google place ID;
- Companies House number;
- enrichment-provider ID.

## prospect_field_evidence

Useful for canonical field provenance.

```text
id
prospect_id
field_name
value_hash
display_value
source_type
source_ref_id
observed_at
confidence
retention_class
is_current
```

---

# 5. Discovery candidates

Keep discovery candidate lifecycle separate from canonical prospects.

## discovery_candidates

```text
id
workspace_id
campaign_id
provider
provider_ref
status
candidate_name
candidate_location
candidate_website_state
candidate_summary_json
first_seen_at
expires_at
resolution_status
resolved_prospect_id
```

Provider content subject to short-lived storage restrictions should expire/purge according to policy.

`provider` is `dataforseo` (primary; Google Maps SERP via DataForSEO) or `google_places` (optional fallback). `provider_ref` is the Google place ID in both cases (DataForSEO falls back to `cid:<id>`). DataForSEO candidates arrive with website/phone in the search result, so `candidate_summary_json` is already enriched and carries `rank`, `rating` and `coordinates` alongside the identity fields until purge.

## campaign_runs (discovery fields)

```text
provider            dataforseo | google_places
provider_mode       standard | priority | live (DataForSEO execution mode), null for Google
provider_requests   reserved search submissions, including uncertain outcomes (free retrievals and enrichment excluded)
provider_cost_usd   sum of provider-reported task cost
cursor_json         { unitIndex, pageToken, pagesFetched, pendingTask?: { taskRef, postedAt, polls } }
```

`pendingTask` holds a queued DataForSEO task (standard/priority mode) between job invocations; it is cleared once the result is retrieved.

Migration 011 keeps normalised discovery pages in `cursor_json.stagedPage` until local inserts, resolution jobs, events, ranking and the cursor advance are complete. The checkpoint records which keys were fresh before insertion. Only matching original `campaign_run_id` rows count on replay. A new run may add ranking observations for known candidates without counting them as new. A persisted `submissionPending` with no confirmed result requires review. Never repeat the possibly paid search automatically. A permanent local write failure closes the linked active run if the database is available. Review its partial rows and checkpoint before a new run.

The existing service-only `purge_expired_discovery_content()` now clears expired staged pages and marks them `pageExpired`. It also removes expired candidate category, website hint, URL in resolution notes and other temporary fields, including leftovers from earlier purges. Candidate references, resolution outcomes and separate rank observations survive. The function returns the number of candidate rows purged. Its effects require a batch or explicit invocation.

## local_rank_observations

Where a listing ranked in the provider's local results for one campaign search unit. Our own measurement: retained, not purged with candidate content, linked to the prospect after resolution. Intended for a later local-SERP-visibility intelligence job; not used by the Opportunity Score yet.

```text
id
workspace_id
campaign_id
campaign_run_id
candidate_id
prospect_id            (set when the candidate resolves)
provider
provider_ref
search_category
search_location
country_code
rank_position          (organic position among local listings, 1-based)
rank_absolute          (position including ads, nullable)
rating                 (listing rating value, nullable)
review_count           (nullable)
observed_at
unique (campaign_run_id, provider, provider_ref, search_category, search_location)
```


## website_audit_runs / website_audit_pages / website_audit_findings (implemented, migrations 006–007)

The first audit slice implements the crawl/evidence layer with these three tables (the logical `crawl_runs` / `evidence_items` / `audits` split above remains the target for scoring and AI layers):

```text
website_audit_runs      id, workspace_id, prospect_id, job_id, requested_by, status (queued|running|completed|blocked|failed),
                        website_url, canonical_domain, crawler_version, rules_version, started_at, completed_at, failed_at, blocked_at,
                        pages_attempted, pages_succeeded, pages_failed, error_summary, site_summary_json, crawl_state_json,
                        retention_class (audit_evidence)
                        unique partial index on (prospect_id) where status in ('queued','running')
website_audit_pages     one row per fetched URL: requested_url, final_url, path, discovered_via (homepage|sitemap|link),
                        discovered_from, page_role, fetch_ok, fetch_error, http_status, content_type, redirect_count,
                        response_ms, response_bytes, title, meta_description, h1_count, h1_text[], h2_count, canonical_url,
                        meta_robots, noindex, nofollow, lang, has_viewport, word_count, internal/external/tel/mailto link counts,
                        form_count, cta_count, json_ld_count, schema_types[], has_structured_data, evidence_json, fetched_at
                        unique (audit_run_id, requested_url); no HTML stored
website_audit_findings  scope (site|page), page_id, code, severity (info|low|medium|high), evidence_json, rule_version
```

`page_role` values: `homepage`, `service`, `location`, `about`, `contact`, `testimonials`, `gallery`, `blog`, `other` (migration 007 added `gallery` and `blog`).

`evidence_json` (page) — v1/v2 keys: `redirectChain`, `externalHosts`, `ctaSamples`, `jsonLdParseErrors`, `hasLocalBusinessSchema`, `canonicalMatchesFinal`, `renderingMode`, `renderingSignals`. `audit-crawler/v3` adds optional keys: `evidenceVersion` (3), `crawlerVersion`, `meaningfulRedirect`, `roleSignals[]`, `locality`, `service`, `headingPattern`, `titleLength`, `metaDescriptionLength`, `h1EmptyCount`, `h2Text[]`, `breadcrumbNames[]`, `links[] {url, text, region, group}`, `linksTruncated`, `socialProfileLinks[]`, `nap {phones, emails, postcodes, addressCandidates, businessNames, hasContactForm}`, `schema {localBusiness, organization, aggregateRating, reviewCount, hasService, breadcrumbNames}`, `headingFingerprint`.

`site_summary_json` (run) — v1/v2 keys unchanged; v3 adds optional `evidenceVersion`, `galleryPagesFound`, `blogPagesFound`, `locationPages[]`, `servicePages[]`, `serviceLocationCombos[]`, `nap`, `schema`, `duplicateTitleGroups[]`, `duplicateMetaGroups[]`, `duplicateTitleMetaPairs[]`, `homepageLinkCount`, `pagesWithoutInboundLinks[]`, `internalRedirects[]`, `linksTruncatedOnAnyPage`. Full shapes, thresholds and the finding catalogue: `docs/AUDIT_RULES.md`.

`status = blocked` and `blocked_at` (migration 009, RL-067): the homepage was answered with a high-confidence bot-challenge / interstitial document, so the website was never crawled. Terminal; not a failure and not a completed crawl. `error_summary` stays null; the provenance is structured: `site_summary_json` then holds only `homepageUrl`, `homepageFinalUrl`, `homepageStatus`, `homepageRedirectChain`, `crawlBlocked: true` and `challenge {detected, kind, confidence, rule, markerFamily, signals[], detectorVersion, url, httpStatus, title, wordCount, internalLinkCount, h1Count, detectedAt}`. The same `challenge` object is stored on the page row at `evidence_json.challenge` whenever the detector matched (any confidence); on a high-confidence row every content column stays at its default. `site_summary_json.challengePages[] {path, kind}` lists secondary pages excluded for this reason on a completed run. No HTML is stored anywhere. The partial unique index still covers only `queued` and `running`, so a blocked run never prevents a new audit.

Events: `audit.requested`, `audit.completed`, `audit.blocked`, `audit.failed`. Job type: `audit.run` with idempotency key `audit.run:<runId>`.

`site_summary_json.crawlScope {pageCap, frontierRemaining}` is stored at finalisation since the audit score was added (absent on earlier runs).

## website_performance_observations / website_audit_scores (implemented, migration 008)

Performance evidence and the deterministic audit score for one audit run. Rules, weights and normalization: [`AUDIT_SCORE.md`](AUDIT_SCORE.md). Both are our own measurements (`retention_class = audit_evidence`), RLS-enabled and granted to the service role only. They are narrower than the logical `evidence_items` / `opportunity_scores` shapes below on purpose: typed columns for the metrics the score reads, and one JSON breakdown instead of a `score_evidence` join, because the audit score is a website-quality score and not the Opportunity Score.

```text
website_performance_observations   one row per (audit run, provider, strategy, URL); also the audit.performance job cursor
  id (deterministic)  workspace_id  prospect_id  audit_run_id
  provider  provider_version  strategy (mobile|desktop)  page_role (homepage in V1)  requested_url  final_url
  status (pending|succeeded|failed)  attempts  error_code  error_summary
  performance_score  accessibility_score  best_practices_score  seo_score            integers 0-100
  fcp_ms  lcp_ms  cls  tbt_ms  speed_index_ms  tti_ms                                lab metrics
  field_data_available  field_scope (url|origin)  field_lcp_ms  field_inp_ms  field_cls  field_overall_category (as returned)
  run_warnings[]  observed_at  retention_class  created_at  updated_at
  unique (audit_run_id, provider, strategy, requested_url)

website_audit_scores               insert-only, one row per (audit run, scoring version)
  id (deterministic)  workspace_id  prospect_id  audit_run_id
  scoring_version (audit-score/v2; older rows keep audit-score/v1)  score_status (complete|provisional|insufficient_evidence)
  overall_score (null when insufficient_evidence)
  technical_score  local_seo_score  content_structure_score  performance_score  crawl_score   null = not evaluated
  evaluated_weight  evidence_coverage  breakdown_json  calculated_at  retention_class  created_at
  unique (audit_run_id, scoring_version)
```

Migration 011 adds service-only `pending_performance_recoveries(p_scoring_version, p_limit)`. It returns workspace and job IDs for matching performance dead letters on completed or blocked runs without the versioned score or score job. Selection rotates every 30 seconds. The default is three records and the upper bound is ten. Browser roles have no execute permission. The existing batch uses the service role. It starts no new schedule.

Events: `audit.performance_completed`, `audit.scored`. The deterministic `audit.performance_recovered` activity records interruption once per run. Job types: `audit.performance` (key `audit.performance:<runId>`) and `audit.score` (key `audit.score:<runId>:<scoringVersion>`).

---

# 6. Contacts

## prospect_contacts

```text
id
prospect_id
full_name
job_title
email
phone
contact_type
source_type
source_ref
business_capacity
verification_status
confidence
obtained_at
privacy_notice_due_at
privacy_notice_status
is_primary
created_at
updated_at
```

Avoid collecting unnecessary personal information.

---

# 7. Compliance

## compliance_profiles

```text
id
prospect_id
entity_type
entity_source
entity_confidence
electronic_mail_policy
policy_reason_code
lawful_basis_note
privacy_notice_version
privacy_notice_status
last_reviewed_at
reviewed_by
```

## suppressions

```text
id
workspace_id
scope
email_hash
domain_hash
phone_hash
identity_keys text[]
prospect_id nullable
reason
source
created_at
created_by
```

`scope` may be:
- contact;
- prospect;
- domain;
- global identity.

## compliance_events

Immutable.

```text
id
workspace_id
prospect_id
contact_id
event_type
policy_version
details_json
created_at
actor_type
actor_id
```

---

# 8. Crawl/audit

## crawl_runs

```text
id
prospect_id
root_url
audit_version
status
started_at
finished_at
page_count
failure_code
artifact_prefix
```

## crawl_pages

```text
id
crawl_run_id
url
normalized_url
status_code
content_type
title
meta_description
canonical_url
robots_meta
h1_count
word_count
rendered
fetch_ms
content_hash
observed_at
```

Large HTML/screenshot payloads should live in object storage, not hot relational rows.

## evidence_items

Central grounding table.

```text
id
prospect_id
audit_id
category
key
value_type
numeric_value
text_value
boolean_value
unit
severity
confidence
source_type
source_locator
observed_at
expires_at nullable
metadata
```

Examples:

```text
category=performance
key=lcp_mobile
numeric_value=5.4
unit=seconds
source_type=pagespeed
```

## audits

```text
id
prospect_id
audit_version
status
started_at
finished_at
website_url
overall_digital_score
summary_status
created_at
```

## audit_findings

```text
id
audit_id
finding_code
category
title
description
severity
confidence
recommended_action
commercial_relevance
created_at
```

## finding_evidence

```text
finding_id
evidence_item_id
```

---

# 9. Scores

## prospect_qualifications

Migration 012 records an owner's dated business evidence, source type and reference, entity, trading status, trading duration, client status, fit and contact route. A signature ties the evidence to the prospect details at verification. The append-only records have workspace-scoped parent keys. See [Qualification and ranking](QUALIFICATION.md) for the server-only snapshot and decision RPCs.

## opportunity_scores

```text
id
workspace_id
prospect_id
qualification_id
verification_id
audit_run_id nullable
audit_score_id nullable
input_revision
freshness_days
created_by
score_version
total_score
commercial_strength
digital_gap
reachability
service_fit
timing
explanation_json
created_at
```

## score_evidence

Migration 012 stores the logical contribution records below in `explanation_json.contributions` on the score. Each component has a rule, points, maximum, explanation and dated references. The foreign keys on the score anchor the source records. No separate join table is needed for this version.

```text
score_id
evidence_item_id
weight
contribution
rule_code
```

---

# 10. Rank Local Brain

## knowledge_documents

```text
id
workspace_id
collection
title
body_markdown
version
status
tags[]
valid_from
valid_until
created_by
created_at
updated_at
```

## knowledge_chunks

Optional retrieval index:

```text
id
document_id
chunk_index
content
embedding
metadata
```

---

# 11. Research

## Private draft review in migration 013

`prospect_research_drafts` stores an immutable first-touch package linked by workspace, prospect and opportunity score. It includes input revision and canonical SHA-256 digest, actor, creation time, provider and model, research and prompt versions, research JSON with the selected offer and cited facts, plain subject and body, structured claims and validation state. The unique key is workspace, prospect, input revision and research version. `prospect_draft_reviews` records the draft, owner, time and final `approved_internal` or `rejected` decision, unique per workspace and prospect.

Only the service role receives SELECT and INSERT on these RLS tables and execute on `research_snapshot` and `record_research`. Every operation checks the authenticated owner on the server. Mutations also recheck the active owner in SQL and share a transaction lock with qualification and suppression. See [private draft review](RESEARCH_DRAFTS.md) for the workflow. The logical entities below are longer-term designs. Migration 013 creates no outbound queue or mailbox.

## prospect_research

```text
id
prospect_id
research_version
summary
business_strength_summary
digital_gap_summary
recommended_angle
recommended_offer_id
warnings[]
model
prompt_version
created_at
```

## research_evidence

```text
research_id
evidence_item_id
```

---

# 12. Offers

## offers

```text
id
workspace_id
name
status
description
price_guidance
eligibility_rules_json
created_at
updated_at
```

---

# 13. Sequences/outreach

## sequences

```text
id
workspace_id
name
status
created_at
updated_at
```

## sequence_steps

```text
id
sequence_id
step_number
delay_after_previous_minutes
purpose
template_policy
requires_approval
created_at
```

## prospect_sequences

```text
id
prospect_id
campaign_id
sequence_id
status
current_step
next_action_at
started_at
stopped_at
stop_reason
```

## outbound_drafts

```text
id
prospect_id
prospect_sequence_id
sequence_step_id
mailbox_id
subject
body_text
body_html
sales_angle
status
model
prompt_version
validation_status
validation_errors[]
created_at
updated_at
approved_by
approved_at
```

## draft_evidence

```text
draft_id
evidence_item_id
claim_key
```

## Local mail sandbox

Migration 014 adds an append-only `sandbox_mail_events` ledger and a service-only `record_sandbox_mail` transaction. The owner must explicitly approve each simulated touch. The draft UUID is the thread ID. Ledger IDs identify messages, and composite foreign keys constrain the parent to the same workspace, prospect and thread. First messages reference the stored, validated draft. The optional follow-up and ten inbound examples are fixed by fixture/v1 in `src/mail/sandbox.ts`. No external content is ingested.

The transaction shares the qualification lock, checks the active owner and disabled sandbox workspace after locking the prospect, and checks the latest evidence, email route, suppression, cap and stop state for delivery. The server also re-renders and verifies the underlying draft. Each simulated touch writes one already-completed `sandbox.simulate` job receipt with IDs only. No handler can claim it. A failed transaction leaves no partial receipt, delivery or activity event. Retry with the same draft and operation.

One reply per fixture per thread is intentional. An ordinary correction is final, with separate keys for subsequent safety escalations. The original label and owner decisions remain visible. Objections persist both delivery-time and current identity hashes through the existing suppression mechanism. A later reply cannot clear a stop. Inbox views require an active owner and a complete result set. This local exercise has no import, enrichment, live transport, automatic scheduling, unrestricted text classification or reply generation.

## messages

Normalized communication log.

```text
id
workspace_id
prospect_id
contact_id
mailbox_id
direction
provider
provider_message_id
provider_thread_id
subject
body_text_ref
sent_at
received_at
message_type
status
created_at
```

Bodies can be stored according to retention/security policy.

---

# 14. Reply intelligence

## reply_classifications

```text
id
message_id
intent
confidence
requires_human
recommended_next_action
reason_summary
model
prompt_version
created_at
corrected_intent nullable
corrected_by nullable
```

---

# 15. Pipeline/sales

## Local meeting pipeline

Migration 015 implements a separate rehearsal of the logical entities below. Only the signed-in active owner in a disabled, local fixture workspace can use `/pipeline`. The server action verifies the session, the loopback gate, strict form fields and the exact regenerated research. No browser role receives a grant. The backend has SELECT and INSERT on the three append-only tables and EXECUTE on the three invoker routines. RLS stays on. The service role is trusted, and its credentials must stay on the server.

- `sandbox_opportunities` links the owner, workspace, prospect and exact positive review to its immutable research draft. The live prospect stage is part of the evidence revision and stays unchanged.
- `sandbox_meetings` links the opportunity to the review current at booking, start instant, time zone, duration and brief/v1. Each brief is reproduced from the pinned, validated research and the versioned question set. The owner can inspect the exact observation, prior message and source records. No new model inference or duplicated provider payload is stored.
- `sandbox_call_results` records one owner decision after the start, with a goal, notes, next step and outcome. A proposal request is a final rehearsal result. A future editable lifecycle needs separate design. Keep only fictional notes in the disposable workspace. Parent deletion cascades to the rehearsal rows.
- `sandbox_interest` checks the latest non-automatic response. A positive human review of interest, a question, pricing or ambiguity qualifies. Negative and deferred replies pause the record. Manual stops, bounces, complaints and opt-outs take precedence. New responses require fresh review. The opening and booking references never change. Stale evidence and changed identities hide the brief.
- `record_sandbox_pipeline` serialises against the mailbox and qualification lock, checks scope and current eligibility again and writes one event per saved step. Matching retries are unchanged. A competing time or outcome returns a conflict. Refresh after an uncertain result. No job is enqueued.
- `sandbox_board` returns one consistent workspace snapshot. More than 100 distinct positive prospects causes the application to withhold the board. Historical funnel totals count each prospect once at each reached stage even after a later stop. Replies exclude automatic notices and bounces. Positive counts require an eligible reply and positive owner review. Meeting rate divides recorded meetings by distinct first simulations. A zero denominator displays a dash. Discovery candidates count rows, matches count distinct resolved prospects, scored and audited counts use stored scores and completed audits respectively. These earlier totals are separate populations because manual imports and verified website absence are allowed.

### Operating costs and release limits

Recorded discovery cost sums campaign run provider_cost_usd once per run across this workspace, in USD. Missing charges, included allowances, hosting, storage, model usage outside this rehearsal and operator time cannot be priced from this field. A recorded zero does not establish zero total cost. Failed jobs include retryable failures and dead letters. There are no extra dependencies, paid calls, mailbox or calendar credentials, background schedules or autonomous tasks for the pipeline. Read cost grows with the number of reviewed prospects and matching identities. Benchmark a larger workload and introduce pagination before changing the limit.

Before any hosted use, reconcile the separate staging migration history, validate retention and backup restoration, repeat private access and concurrency checks, review usage and cost limits, and obtain separate approval. Use the documented CLI dry run only against an authorised target. Stop on unexpected migration history. No live sending or calendar integration is included.

## opportunities

```text
id
workspace_id
prospect_id
owner_user_id
stage
estimated_value
currency
recommended_offer_id
source_campaign_id
created_at
updated_at
won_at
lost_at
loss_reason
```

## meetings

```text
id
opportunity_id
prospect_id
start_at
end_at
timezone
provider_event_id
status
meeting_url
notes
created_at
updated_at
```

## call_briefs

```text
id
meeting_id
prospect_id
summary
top_findings_json
questions_json
objections_json
recommended_offer
model
prompt_version
created_at
```

## call_notes

```text
id
meeting_id
author_user_id
notes
transcript_ref
created_at
```

## proposal_inputs

```text
id
opportunity_id
problem_summary_json
goals_json
scope_json
commercial_notes_json
timeline_notes_json
risks_json
next_step
created_at
```

---

# 16. Activities/events

## activity_events

Immutable user-facing timeline.

```text
id
workspace_id
prospect_id
campaign_id nullable
event_type
actor_type
actor_id
summary
metadata
created_at
```

## domain_events

For async processing/outbox pattern.

```text
id
workspace_id
aggregate_type
aggregate_id
event_type
payload
occurred_at
published_at
attempts
```

Use a transactional outbox so DB changes and queued work do not drift apart.

---

# 17. Jobs/observability

## workflow_runs

```text
id
workspace_id
workflow_type
entity_type
entity_id
status
attempt
input_hash
output_hash
provider
started_at
finished_at
error_code
error_message_safe
usage_json
cost_estimate
trace_id
```

---

# 18. API design

Prefer server actions/internal BFF for first-party UI where suitable, but preserve domain endpoints/services.

Illustrative REST-style contract:

## Campaigns

```text
POST   /api/campaigns
GET    /api/campaigns
GET    /api/campaigns/:id
PATCH  /api/campaigns/:id
POST   /api/campaigns/:id/run
POST   /api/campaigns/:id/pause
```

## Prospects

```text
GET    /api/prospects
GET    /api/prospects/:id
PATCH  /api/prospects/:id
POST   /api/prospects/:id/qualify
POST   /api/prospects/:id/audit
POST   /api/prospects/:id/research
POST   /api/prospects/:id/score
```

## Audits

```text
GET    /api/audits/:id
POST   /api/audits/:id/retry
GET    /api/prospects/:id/audits
```

Implemented page route (not an API): `GET /audits/:auditRunId/report`, the client-facing audit report. Read-only and workspace-scoped; it reads `website_audit_runs`, `prospects`, `website_audit_pages` (role, fetch status, `evidence_json->challenge`), `website_audit_findings`, `website_performance_observations` and the newest `website_audit_scores` row of the run, and writes nothing. No new table, column or migration. Internal only: no public or tokenised access; `noindex` is set but is not access control. Spec: `docs/AUDIT_REPORT.md`.

## Outreach

```text
POST   /api/prospects/:id/drafts
PATCH  /api/drafts/:id
POST   /api/drafts/:id/approve
POST   /api/drafts/:id/reject
POST   /api/drafts/:id/send
POST   /api/prospect-sequences/:id/stop
```

## Inbox

```text
GET    /api/inbox
GET    /api/threads/:providerThreadId
POST   /api/messages/:id/classify
POST   /api/messages/:id/suggest-reply
```

## Compliance

```text
GET    /api/prospects/:id/compliance
POST   /api/prospects/:id/compliance/review
POST   /api/suppressions
GET    /api/suppressions/check
```

## Sales

```text
POST   /api/opportunities
PATCH  /api/opportunities/:id
POST   /api/meetings
POST   /api/meetings/:id/call-brief
POST   /api/opportunities/:id/proposal-inputs
```

---

# 19. Event catalogue

Core domain events:

```text
campaign.created
campaign.run_requested
candidate.discovered
candidate.resolution_requested
prospect.created
prospect.updated
prospect.suppressed
prospect.qualified
audit.requested
audit.completed
audit.failed
score.completed
research.requested
research.completed
draft.requested
draft.created
draft.approved
message.send_requested
message.sent
message.send_failed
reply.received
reply.classified
sequence.stopped
meeting.created
opportunity.created
opportunity.won
opportunity.lost
```

Handlers must be idempotent.

---

# 20. Indexes

At minimum:

```text
prospects(workspace_id, status)
prospects(workspace_id, pipeline_stage)
prospects(workspace_id, current_opportunity_score desc)
prospects(canonical_domain)
prospects(company_number)
prospect_source_refs(provider, external_id)
campaigns(workspace_id, status)
discovery_candidates(campaign_id, status)
evidence_items(prospect_id, category, key)
audits(prospect_id, created_at desc)
messages(provider, provider_message_id)
messages(prospect_id, sent_at/received_at)
suppressions(workspace_id, email_hash)
prospect_sequences(next_action_at, status)
workflow_runs(status, workflow_type, started_at)
```

---

# 21. Retention classes

Every source/integration should map fields into a retention class:

```text
canonical_business_data
temporary_discovery_data
personal_contact_data
provider_restricted_data
audit_evidence
communication_record
suppression_record
operational_log
```

Retention behavior is configuration/policy driven.

This is essential for a system combining Google-origin content, public web content, contact data and email.

### Isolated staging and the job API

The split runtime adds no schema changes. Migrations 014 and 015 belong to the local sandbox. A failed expiry RPC stops the private process before job claim. The web Worker can enqueue work through owner actions. GET and POST on /api/jobs/run return a private, non-cacheable 503 on Workers and in either split runtime, including with valid bearer credentials. The private batch executable calls runJobBatch directly using the existing PostgreSQL queue, recovery, leases, purge and idempotency rules. One invocation can claim at most one job across all workspaces in the isolated database. Never connect this tool to a shared project.

## Migration 016 · private owner controls

Append-only owner_actions uses a workspace-scoped unique action key and sequence ordering. Thread decisions have a composite foreign key to the precise mail event. Pause and resume compare the last switch ID. The guard_simulation trigger rejects early, paused, over-cap and incomplete-sync attempts inside the existing receipt transaction. record_owner_action serialises with qualification, validates active ownership and rechecks the current positive review before saving replies, tasks and final outcomes. owner_metrics aggregates segments, costs, job states and exceptions without returning messages. Server-only access with SELECT and INSERT, no browser grants.

mail_checkpoint stores a hold, inbound IDs and a compare-and-set history cursor for one synthetic mailbox per workspace. The test thread is the draft UUID. Stop and suppression are recorded transactionally with the receipt. A history page with a next-page token keeps the hold active. No raw provider body, sender or credential is stored. A new message ID repeating an ordinary fixture stops that thread so it cannot reuse an earlier review. Replaying the same receipt is idempotent. This is unsuitable for a real inbox. Replies and transcripts entered by owners are fictional local records. Keep this database disposable. No automated removal of business records is enabled.

## Disconnected mailbox candidate

Migration 017 adds mailbox_connections and the service-only mailbox_transition RPC. The workspace is the primary key and the owner belongs to that workspace. Store a hashed session-bound challenge, a sealed verifier expiring after five minutes, a revision and a sealed refresh grant. Expired flows are rejected and cleared on the next authorised operation. No email content, access tokens, addresses or plaintext OAuth material belong in this table. Disconnect deletes the row. See [rehearsal limits](MAILBOX_INTEGRATION.md). No public endpoint or hosted application.

### Inbox recovery on disposable PostgreSQL

Migration 018 adds one RLS-protected inbox_recovery row per synthetic workspace and a service-only inbox_step operation. The workspace and owner reference workspace_users. Open acquires the existing qualification lock, holds the inbox before reading and returns the persisted position and revision. The batch contains at most 50 message and thread references plus its next cursor. Ingest checks the first reference and reuses the idempotent 016 receipt, thread stop and suppression transaction. Checkpoint compares the revision and removes a single ID, requiring a receipt for known inbound mail. A malformed item can move to the back of the batch without being removed. A stale revision is rejected. The legacy cursor cannot advance through the hold. A separate owner acknowledgement at review removes the row and advances history atomically. Only synthetic identifiers and cursors are retained. No body or address belongs in the position.

The mailbox_transition verify operation checks an active owner and matching revision without returning a grant. Beginning replacement immediately discards the old grant. Pending flows inherited from 017 cannot revive their previous grant.

## Sprint 9 local sales board

Migration 019 preserves the append-only tables in 015 and the action keys in 016. It replaces the earlier read of the board and separate full action log on the pipeline page. The server uses one stable invoker RPC, `sandbox_sales_board`, with the authenticated owner, workspace and qualification age limit. A revoked membership or foreign workspace returns null. The response includes the 015 snapshot, inbox hold, lifetime proposal wins and losses, and relevant actions only. Direct results and proposal decisions count once each. The 100-prospect limit remains. The operations page still needs the separate bounded action and mailbox logs.

The shared `sandbox_interest` check now vetoes a recovery row, the latest sync hold or an unfinished page. Both write routines repeat it after taking the same workspace lock as the inbox. An unread objection might concern any prospect. The pause therefore covers the workspace, including meetings, outcomes, proposal decisions and approved answers. Counts survive. A later stop, stale evidence or missing fresh review still withholds the card after release. Already rendered pages and downloaded files cannot be recalled.

The six optional handoff fields are problem, scope, objections, exclusions, assumptions and risks. Each accepts at most 400 characters. Omitted values remain unknown. TypeScript builds proposal-inputs/v1 from the stored goal, needs, next step and owner statements. The recommended service comes from the verified research. A transcript stays in the private handoff and has no role in inference or export. The call sheet uses brief/v1, the reply at booking and the latest eligible reply. It does not claim a verified case study or infer attendance, budget or acceptance.

Review dates mean 09:00 Europe/London, including summer time. A dated proposal task survives closure until explicitly completed. Direct wins and losses capture a next-step note only. Refresh for new times and decisions. Use only synthetic records in an isolated local database. Migration 019 adds no tables, grants to browser roles, jobs, calendar integration, provider requests or live CRM writes.

## Sprint 10 local operations

Migration 020 adds service-only functions over the existing workspace records. Server actions verify the active session and derive both IDs. The application requires loopback fixtures with sending disabled. Database access requires an active owner in a sandbox workspace with sending disabled.

- `owner_operations` reads the sales board, campaign, category, town and score segments, draft decisions, reply edits and open plans in one statement. The server validates the board and returns a summary and task links to the page. A hold hides plans. The 101st open plan or positive prospect makes the sales report unavailable. No partial totals are presented as complete.
- The rolling 7 and 30 day windows use the earliest first touch per prospect and include outcomes recorded so far. A prospect can appear in both windows. Replies exclude system messages and bounces. A later opt-out preserves historical wins and stops further action. Draft decisions are counts of reviews. Discovery costs are recorded campaign run USD divided by distinct resolved prospects for the workspace average. A dash indicates an absent denominator.
- `owner_health` returns counts by known job type, maps other names to a fixed label and lists up to 12 recent failures, dead letters and stale locks. Stale jobs remain in the running total. Times measure creation to completion including queue waits. No provider health, worker uptime or cost is inferred. The touch count resets at midnight UTC.
- `release_score_retry` locks the workspace and job and rechecks owner access, pause, recovery, attempt, exact due time, remaining budget, audit association and scoring version. It brings forward an existing failed audit.score job once and records the operator in activity_events. No payload, lock, status, retry count, budget or worker changes. Update the v2 guard in a future migration if the active scoring version changes.
- The operations page bounds each optional report and health RPC to two seconds and requests cancellation on timeout. It still requires owner verification and a separate switch read. No deadline applies to writes. A timeout does not confirm cancellation of server-side SQL.
- The recovery triggers block simulated first touches, follow-ups and switch resumes while a recovery row, hold or pending page exists. Inbound stops remain available. No new provider content is retained.

## Verified business email on an existing prospect (022)

The server derives workspace, owner and freshness policy from the session and configuration. Only the service role can execute `record_email_verification`. Under the qualification lock it checks active ownership, the prospect revision, a blank address, no final draft decision and current operator evidence. The owner must select email or both routes. Verification means the owner checked the source. It does not prove deliverability or permission to send.

The transaction normalises the address on `prospects` and calls `record_qualification` for the same prospect. The append-only qualification stores the owner, contact route, evidence date, reference and identity signature including the email. The activity event and the primary_email field evidence share the qualification ID. The field evidence stores a hash and the UTC observation date without copying the address. When local mail fixtures are on, the server accepts only fictional .invalid addresses. A duplicate, suppression or failed verification rolls back the whole operation. Matching uses the existing workspace snapshot including domain suppressions. A replay sees a stale revision. Older scores and pending drafts remain in history but their revisions cannot be reused. No job, message or automatic audit is created.
