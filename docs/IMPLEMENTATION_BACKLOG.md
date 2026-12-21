# Rank Local Growth OS — Implementation Backlog

This backlog is ordered by dependency and revenue value.

Ticket IDs are stable planning identifiers.

---

# EPIC 0 — Engineering Foundation

## RL-001 Repository + TypeScript standards
**DoD**
- app boots locally;
- lint/typecheck/test commands;
- environment validation.

## RL-002 Environment separation
- local/staging/prod config;
- `SEND_MODE`;
- provider sandbox settings.

## RL-003 Auth + workspace

Sprint 1 implementation pending independent acceptance. Requires server-verified Auth, active owner membership and isolated access tests with migration 010. No live rollout is included.

- login;
- one workspace;
- owner role;
- future `workspace_id` architecture.

## RL-004 Database migrations
- migration framework;
- seed data;
- rollback strategy.

## RL-005 Structured logging + Sentry
- trace IDs;
- safe error messages;
- background-job correlation.

## RL-006 Durable job framework
- enqueue;
- retry;
- idempotency;
- dead-letter behavior.

## RL-007 Domain-event outbox
- transactional event write;
- publisher worker;
- exactly-once effect strategy via idempotency.

---

# EPIC 1 — CRM, Campaigns & Compliance Core

## RL-010 Prospect schema
## RL-011 Prospect list UI
## RL-012 Prospect detail shell
## RL-013 Campaign schema
## RL-014 Campaign builder UI
## RL-015 Source-reference model
## RL-016 Field provenance
- Migration 022 links a missing business email to owner verification on the prospect detail page (RL-012). It checks duplicate and suppressed identities (RL-017, RL-020) before accepting the evidence. Existing addresses and final draft decisions cannot be replaced here.
## RL-017 Deduplication service
## RL-018 Entity-merge review queue
## RL-019 Suppression store
- Implemented for review in migration 012. Owner-confirmed suppression retains matching identity hashes across campaigns and reimports.
## RL-020 Suppression preflight service
- The [qualification workflow](QUALIFICATION.md) checks suppression on every read and decision. Import, enrichment and outbound preflights remain separate work.
## RL-021 Compliance profile + policy engine
## RL-022 Activity timeline

**Milestone check:** manually create prospects/campaigns and suppress a prospect.

---

# EPIC 2 — Discovery

## RL-030 Provider abstraction
Interface:
```text
searchCandidates()
getReferenceDetails()
```

## RL-031 Google Places discovery adapter (optional fallback)
- Text Search/field-mask support;
- provider attribution/policy notes;
- retain place ID correctly;
- candidate TTL/purge.

## RL-031a DataForSEO discovery adapter (primary)
- Google Maps SERP endpoints, one task per search unit, contact fields included;
- `DATAFORSEO_MODE` standard (queued task_post + task_get, default) / priority / live, same normalised output;
- ranking position, rating and coordinates captured separately from identity; `local_rank_observations` per run;
- request cap per run, candidate cap, provider cost and mode recorded on `campaign_runs`;
- My Business Info lookup only for purge re-fetch;
- no website crawling through the provider;
- provider selected by `DISCOVERY_PROVIDER` (default `dataforseo`); Google key optional.

## RL-032 Territory search planner
- towns/postcodes;
- category expansion;
- pagination/cursors;
- caps.

## RL-033 Discovery run worker
## RL-034 Candidate review UI
## RL-035 Candidate resolver
## RL-036 Official website verifier
- Reliability update for review. Verifier `v2` treats timeouts and rate limits as inconclusive. A 403 still establishes reachability. Search attempts, staged-page recovery and expiry are covered by the discovery regressions and migration 011.
## RL-037 Companies House adapter
## RL-038 Corporate-entity classifier
## RL-039 Discovery quality metrics

**Milestone check:** campaign produces deduplicated canonical prospects without relying on permanent storage of restricted discovery payloads.

---

# EPIC 3 — Website Audit

## RL-050 SSRF-safe URL fetcher
Critical security ticket.
- implemented in `src/audit/safe-fetch.ts`: scheme/credential/port/host/IP checks, DNS validation with connection pinning, per-hop redirect revalidation, timeout, byte cap, HTML-only parsing (see `ai/skills/ssrf-safe-http`).

## RL-051 Crawl scheduler
- implemented: bounded frontier (homepage → sitemap → links), role prioritisation, persisted crawl state, `audit.run` job.
## RL-052 HTML metadata parser
- implemented in `src/audit/extract.ts` (cheerio).
## RL-053 Heading/content parser
- implemented (H1/H2, word count).
## RL-054 robots/sitemap parser
- implemented in `src/audit/sitemap.ts`.
## RL-055 internal-link graph
- implemented within crawl scope (audit-crawler/v3): per-page stored links with anchor text, region and menu parent (`evidence_json.links`), inbound-link graph at finalisation (`src/audit/site-evidence.ts`), homepage coverage of service/location pages, meaningful internal redirects, pages without inbound links; whole-site graph still out of scope.
## RL-056 structured-data parser
- implemented (JSON-LD @graph/@type, microdata itemtype, RDFa typeof); v3 adds LocalBusiness/Organization detail (name, telephone, PostalAddress, areaServed, geo, sameAs, opening hours, price range), AggregateRating/Review counts, BreadcrumbList names and `@id` reference resolution (`src/audit/schema.ts`).
## RL-057 CTA/contact detector
- implemented (tel/mailto/form/CTA counts, contact page role); v3 adds NAP observations with provenance (`src/audit/nap.ts`): phones, emails, UK postcodes, address candidates, business-name signals, contact-form presence.
## RL-057a multi-signal page classification
- implemented (`src/audit/classify.ts`): path keywords, page schema type, H1/title "X in PLACE" pattern, breadcrumb parent, homepage navigation parent; roles `gallery` and `blog` added (migration 007).
## RL-058 PageSpeed adapter
- implemented: provider-neutral `PerformanceProvider` (`src/performance/provider.ts`), PageSpeed Insights v5 adapter with an optional key, `audit.performance` job (homepage only, mobile + desktop, one request per invocation, bounded retries), `website_performance_observations` (migration 008). Field data is stored when returned; a dedicated CrUX adapter remains RL-059.
## RL-059 optional CrUX adapter
## RL-060 rendered screenshot worker
## RL-061 evidence-item writer
- implemented as `website_audit_pages` + `site_summary_json` (migration 006).
## RL-062 finding rules engine
- implemented in `src/audit/findings.ts` (`audit-rules/v3`): 31 codes with fixed severity, static text and stored evidence; thresholds in `src/audit/thresholds.ts`; catalogue and limitations in `docs/AUDIT_RULES.md`. Near-duplicate body-content detection is documented as not implemented.
## RL-063 audit summary UI
- minimal panel on the prospect page (status, pages, findings).
## RL-064 evidence inspector
- Implemented for review. Expand a finding on the private prospect page to see stored page paths, sample counts, measurements and thresholds when present. The report shares the same allow-listed evidence.

## RL-065 audit retry/failure UI
- Implemented for review. Active and retrying work cannot be submitted twice. An eligible owner can request a fresh audit after a failure. The server checks the latest run and linked dead job before closing a stale active audit. Measurement controls target the displayed run.

## RL-066 recover audits stranded by a dead-lettered `audit.performance` job
- Implemented for review. Migration 011 and `src/performance/recovery.ts` resume interrupted recovery, preserve terminal measurements, record one operator warning and request one versioned score from stored evidence. No new provider request or schedule. See `docs/AUDIT_SCORE.md` section 2.

## RL-067 Detect bot/challenge/interstitial pages during audit crawl
- implemented: deterministic detector `challenge-detector/v1` (`src/audit/challenge-detection.ts`), terminal run status `blocked` + `blocked_at` (migration 009), homepage challenge stops the crawl after one request, secondary challenge pages excluded and never followed, operational findings `challenge_page_detected` / `challenge_page_suspected` (`audit-rules/v4`, `audit-crawler/v4`), `audit-score/v2` (blocked run = Performance only, always `insufficient_evidence`; ordinary sites score exactly as under v1), minimal "Audit blocked" panel on the prospect page. Rules and limitations: `docs/AUDIT_RULES.md` §7, `docs/AUDIT_SCORE.md` §5.6. Detection only: no solving, no evasion, no automatic retry.
- validated 2026-09-19: migration 009 deployed through the CLI flow; one live audit of a real 15-page trade site that had previously been challenged completed normally under `audit-crawler/v4` with no detection at any confidence and an `audit-score/v2` result whose crawl-derived categories equal its earlier `audit-score/v1` row; the blocked path is covered by the mocked-fetch job tests (`tests/audit/audit-job.test.ts`). No audit was repeated to provoke a challenge. Follow-ups: RL-068, RL-069.
- original problem statement:
- known gap, seen live on 2026-09-19: a host's anti-bot layer answered the crawler with an HTTP 200 interstitial ("One moment, please...", 8 words, no links, sitemap unreachable). The crawler stored it as the homepage, the run completed with 1 page, and `audit-score/v1` correctly scored that evidence as `complete`, which misrepresents the site. PageSpeed, fetched by Google, measured the real page in the same run.
- wanted: deterministic detection in the crawler (no LLM): known challenge titles/markers and vendor headers, a near-empty body with no links, a sitemap that stops answering, contradiction with an earlier run's page count. A detected challenge marks the run blocked/not evaluated with a safe reason instead of completing, produces no findings from the interstitial, and leaves the score `insufficient_evidence` or unwritten. No challenge solving or evasion; respect the host's decision and report it.

## RL-068 Site-wide escalation and retry policy for challenged crawls
- Conservative stop implemented for review. Three consecutive high-confidence secondary challenges stop further crawling and mark coverage as partial. Only the homepage can block the whole audit. Automated retries and changes to headers or identity remain excluded.

## RL-069 Detect challenge/interstitial responses served with HTTP 403/503
- Implemented for review in `audit-crawler/v5`. Only high-confidence, corroborated error HTML qualifies. Ordinary HTTP errors and non-HTML responses stay failures. See `docs/AUDIT_RULES.md`.

**Milestone A:** `Find + Audit`.

Acceptance:
- run a trade/location campaign;
- choose a prospect;
- audit finishes;
- top findings have source evidence;
- failures do not block app.

---

# EPIC 4 — Scoring & Research

## RL-070 Score v1 rules
- Implemented for review. [Opportunity scoring v1](QUALIFICATION.md) uses current dated verification and stored website evidence to rank prospects for human review.
- implemented: `audit-score/v1` (`src/audit/score/`), a website-quality score from stored evidence with pass / partial / fail / not-evaluated rules, denominator normalization and evidence-sufficiency states; documented in `docs/AUDIT_SCORE.md`. This is the audit score, not the Opportunity Score of spec §12.
## RL-071 Score versioning
- Migration 012 records immutable opportunity score components, source links, version, evidence window and input revision.
- implemented for the audit score: `scoring_version` on immutable `website_audit_scores` rows, unique per (audit run, version).
## RL-072 Score explanation UI
- The private prospect page explains each opportunity contribution. The ranked list links to the full decision and withholds outdated scores.
- minimal internal panel on the prospect page (overall, status, categories, mobile/desktop performance, field-data availability, coverage, version). The per-rule explanation view is part of the client report (RL-072a).
## RL-072a Client-facing website audit report
- implemented: `/audits/[auditRunId]/report`, a server-rendered, printable report built only from stored evidence (run, pages, findings, performance observations, score breakdown) through a pure model (`src/report/model.ts`) and static label maps (`src/report/labels.ts`); score-state handling (complete / provisional / insufficient / pending), blocked-audit state, historical-version notice, A4 print stylesheet, "View client report" on the prospect page. No LLM, no recommendations, no migration, no public access. Spec: `docs/AUDIT_REPORT.md`.
## RL-073 Offer catalogue
- The [internal research workflow](RESEARCH_DRAFTS.md) uses three versioned offer labels and fixed calls to action. An editable catalogue remains open.
## RL-074 Rank Local Brain schema
## RL-075 Brain editor
## RL-076 Retrieval service
## RL-077 AI gateway
- The existing router now hashes nested JSON deterministically. Only the local mock selector is used for research. No provider integration.
## RL-078 Research synthesizer
## RL-079 Sales-angle selector
## RL-080 AI provenance logging
## RL-081 Research review UI
- RL-078 to RL-081 implemented for private review. The current ranked prospect supplies a bounded observation, research, offer and dated evidence via migration 013.

Acceptance:
- top-opportunity list is rankable;
- score can be explained from evidence;
- research cannot cite unknown evidence IDs.

---

# EPIC 5 — Drafting & Grounding

## RL-090 Sequence schema/editor
## RL-091 Email-draft service
## RL-092 Structured claim output
## RL-093 Grounding validator
## RL-094 Unsupported-number validator
## RL-095 Draft approval queue
- RL-091 to RL-094 implemented for simulated first-touch drafting. Fixed rendering and exact claim, number and provenance comparisons block unsupported copy. RL-095 supports one internal decision on the prospect. A separate queue and delivery approval remain outside this scope.
## RL-096 Draft editor
## RL-097 Regenerate-with-feedback action
## RL-098 Draft quality metrics

**Milestone B:** `Audit + Draft`.

Acceptance:
- one click creates a grounded draft;
- unsupported claim blocks approval;
- operator sees exact evidence.

---

# EPIC 6 — Gmail Send

## RL-110 OAuth mailbox connection
## RL-111 Mailbox health
## RL-112 Gmail draft/send adapter
Sandbox coverage in migration 014 spans RL-113–115 and RL-117–119. Manual simulations are capped and retryable. Live delivery and automatic scheduling remain deferred.

## RL-113 Idempotent send controller
## RL-114 Provider message/thread persistence
## RL-115 Daily send caps
## RL-116 Sequence scheduler
## RL-117 Pre-send compliance/suppression check
## RL-118 Send audit log
## RL-119 Send failure/retry UI

**Milestone C:** `Approve + Send`.

Acceptance:
- staging cannot live-send;
- production approved message sends once only;
- provider IDs map back to prospect.

---

# EPIC 7 — Inbox & Replies

## RL-130 Gmail inbound sync
Sandbox coverage for RL-131–137 and RL-140 uses fixed fictional responses and deterministic tests. Real sync, reply drafting, sending and general classifier evaluation remain deferred. See [local test inbox](../README.md#local-test-inbox).

## RL-131 Thread mapper
## RL-132 Immediate sequence stop on genuine reply
## RL-133 Bounce/system detector
## RL-134 Hard opt-out detector
## RL-135 Suppression propagation
## RL-136 Reply classifier
## RL-137 Classification review UI
## RL-138 Reply draft generator
## RL-139 Reply approval/send
## RL-140 Classification evaluation harness

**Milestone D:** `Reply + Stop`.

Acceptance:
- explicit unsubscribe is suppressed before another send;
- positive reply appears in inbox queue;
- wrong classification can be corrected and logged.

---

# EPIC 8 — Pipeline & Meetings

Sprint 6 local scope for review. RL-150–155 have a [manual owner workflow](DATA_MODEL_AND_API.md#local-meeting-pipeline) in the mail sandbox with one opportunity and one meeting per fictional prospect. RL-156–159 have structured call notes, a deterministic summary and manual next step. Transcript ingestion, a complete proposal export, editable stages, calendar integration and task execution are deferred. Production acceptance remains open.

## RL-150 Opportunity table
## RL-151 Pipeline board
## RL-152 Meeting record
## RL-153 Calendar-link/manual meeting workflow
## RL-154 Call brief generator
## RL-155 Call brief UI
## RL-156 Call notes/transcript input
## RL-157 Call summary generator
## RL-158 Proposal-input builder
## RL-159 Next-action task

**Milestone E:** `Meeting + Brief`.

At this point V1 has a complete lead-to-meeting loop.

---

# EPIC 9 — Analytics & Operations

Sprint 6 exercises RL-170 with distinct prospects, plus limited counts for RL-174–176 covering draft decisions, recorded discovery spend and failed jobs. Further segmentation, edit histories, billing reconciliation and an operations dashboard remain open. Hardening checks apply to the sandbox only.

## RL-170 Funnel aggregation
## RL-171 Campaign analytics
## RL-172 Category/geography breakdown
## RL-173 Score-band conversion
## RL-174 Draft rejection/edit metrics
## RL-175 Provider/API cost metrics
## RL-176 Job-health dashboard
## RL-177 Agent-map visualization
## RL-178 Circuit breakers
## RL-179 Audit/bounce/opt-out alerts

---

# EPIC 10 — Public Audit Pages (V1.1)

## RL-196 Report authentication and sharing hardening
- Internal access controls are implemented for independent review alongside RL-003. The report and its loader require a verified owner and matching workspace, prospect and audit run. Public sharing remains blocked pending separate approval and RL-190–195. Keep URLs internal and obtain explicit approval before any external delivery.
## RL-190 Opaque share token
## RL-191 Expiry/revoke
## RL-192 Public audit renderer
## RL-193 Noindex/privacy defaults
## RL-194 CTA tracking
## RL-195 Audit-view events

---

# EPIC 11 — Hardening

## RL-200 Security review
## RL-201 SSRF penetration tests
## RL-202 OAuth scope review
## RL-203 retention/purge jobs
## RL-204 GDPR/PECR workflow review
## RL-205 Google data-policy review
## RL-206 backup/restore test
## RL-207 load test
## RL-208 queue recovery test
- RL-006 / RL-007 request creation only. Migration 021 covers atomic discovery and website audit starts, late replay and active-target exclusion. Run the rollback suite in `supabase/tests/021_atomic_run_requests.sql` on disposable PostgreSQL alongside concurrent request and interruption exercises. Provider execution and outbox publication remain separate.
## RL-209 outbound emergency kill switch
## RL-210 incident runbook

---

# Suggested development order

```text
Week/Sprint 1:
Foundation + prospect/campaign core

Sprint 2:
Discovery + canonical resolution

Sprint 3:
Crawler + deterministic evidence

Sprint 4:
Audit UI + scoring

Sprint 5:
Brain + research + drafting

Sprint 6:
Grounding + approval queue

Sprint 7:
Gmail send + scheduler

Sprint 8:
Inbound reply + stop/suppression

Sprint 9:
Pipeline + meeting brief

Sprint 10:
Analytics + agent/job control centre + hardening
```

This is sequencing, not a promise of calendar duration. Actual velocity depends on developer capacity, provider onboarding and QA.

---

# First build slice — recommended

Do not start by building the full dashboard.

Build one end-to-end vertical slice:

```text
1 campaign
→ 1 discovery provider
→ canonical prospect
→ 1 website
→ deterministic audit
→ opportunity score
→ AI research
→ one email draft
→ grounding validation
→ human approval screen
```

Do not integrate live sending until the draft/evidence quality is good.

Then add Gmail.

This gives the fastest route to proving that the system finds genuinely useful sales opportunities.

---

# Definition of V1 Done

V1 is done when Rank Local can operate this loop without spreadsheets:

1. create target campaign;
2. discover and resolve prospects;
3. automatically audit;
4. rank opportunities;
5. inspect evidence;
6. create grounded personalised outreach;
7. approve/send;
8. automatically stop on reply/opt-out;
9. triage reply;
10. create sales opportunity;
11. view meeting brief;
12. track funnel from discovered to meeting/won.

Anything outside that loop is secondary.

### S1-09 — Hosted staging remains open

Local split runtime implemented for synthetic audits. Require isolated Supabase migration history, private Cloudflare access, controlled HTTPS transport, restart, duplicate delivery, session revocation, cross-workspace evidence, restore and usage checks on hosted infrastructure before any hosted change. The mail and meeting exercises remain local. See ISOLATED_STAGING.md.

## Sprints 7–10 · local milestone, migration 016

- RL-110–119. OAuth and Gmail request contracts tested with injected responses. Health, scheduled review windows, campaign caps and transaction vetoes. Live callback, durable grants, approved production transport and reconciliation of uncertain deliveries remain open.
- RL-130–140. History delta pages, durable synthetic cursor, opt-out priority, classification examples and editable internal reply approval. Live MIME ingestion, full resync after a stale history ID, representative evaluation and live reply sending remain open.
- RL-150–159. Proposal handoff, optional transcript field, downloadable brief, task completion and win/loss transition. One meeting per rehearsal. No external calendar, recording upload or automated execution.
- RL-170–179. Private conversion segments, costs, draft and reply counts, job map by type, incomplete-sync hold and alerts in the app. No autonomous notifications. No costs inferred for unmetered providers.
- RL-200–210. Local permission, rollback, stop, concurrency and restore checks. See SALES_OPERATIONS.md. Hosted recovery, retention policy, production provider reviews and production load acceptance remain open. Public report links remain deferred.

### RL-110, RL-114 and RL-130 development checkpoint

[Disconnected integration](MAILBOX_INTEGRATION.md) adds owner-bound consent handlers and encrypted grant persistence, read-only reconciliation and a bounded recovery algorithm. No live acceptance. The callback route, remote vault and revocation, durable inbox store, approval and delivery ledger, and hosted verification are open.

### Sprint 8 · RL-130–137 and RL-140, migration 018

Synthetic resync persists the remaining message references. Each objection is committed before removing its reference. Superseded positive replies leave the review queue. Starting replacement consent clears the previous grant and both exchanges and refreshes recheck the owner revision before profile access. See MAILBOX_INTEGRATION.md for the boundaries. Real inboxes, provider thread mapping, classifier evaluation on representative messages, deletion handling, hosted credentials and sending remain open.

### Sprint 9 · RL-150–159, migration 019

The local pipeline adds a prioritised owner queue, separate proposal and closed stages, evidence-backed call sheets, optional structured notes and private text and JSON proposal inputs. Inbox recovery pauses all sales progression through final review. See [the sales board contract](DATA_MODEL_AND_API.md#sprint-9-local-sales-board). One fixed meeting per rehearsal. Calendar integration, recording ingestion, rescheduling, external delivery and hosted acceptance remain outside this local slice.

### Sprint 10 · RL-170–179 and local hardening · migration 020

The local RL-209 check covers a stalled dashboard read and both simulated touches during inbox recovery. Local first-touch cohorts, conversion and recorded spend per match, independent job health, stale locks, guarded score retries and inbox recovery stops. See [operations](SALES_OPERATIONS.md) for the incident procedure. RL-200 and RL-206–210 remain partial. Hosted backup, representative load, external provider monitoring, billing reconciliation, retention and policy sign-off, manual dead-letter recovery and any real transport require separate review. No live workflows.
