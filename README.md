# Rank Local Growth OS

## Local development

```bash
cp .env.example .env.local
npm install
npm run dev
```

Open http://localhost:3000. The app can build without credentials. Business pages and actions require a verified owner, including in local development. Keep `SEND_MODE=disabled` and workers, schedules and external providers off during access checks.

### Mailbox development

The [read-only mailbox rehearsal](docs/MAILBOX_INTEGRATION.md) requires no credentials and has no active route or runner. Production rejects mail fixtures and all sending modes except disabled. The full migration range below applies only to disposable local tests. Migration 018 keeps interrupted inbox scans on hold and stores the remaining message references until owner review.

### Owner sign-in

1. In an isolated Supabase environment, apply migrations 001–022. Provision a confirmed email/password Auth user and an active `owner` membership in `workspace_users` for the configured workspace. Its `user_id` must equal the Auth UUID. The seed alone cannot grant a session. There is no application signup, membership editor or workspace selector.
2. Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` for that environment. Set `WORKSPACE_ID` and `SUPABASE_SERVICE_ROLE_KEY` only on the server. Never put keys, tokens or real credentials in fixtures or source control.
3. Sign in at `/login`. After verification, approved internal page paths can be restored. Query strings and submitted form bodies are discarded. Sign out in the header or report toolbar. If Auth cannot confirm revocation the browser session is cleared and the user is warned to check the account with an administrator.
4. Use HTTPS outside local development. Session cookies are HttpOnly, SameSite Lax and Secure in production or any non-local environment. Missing configuration, Auth or membership fails closed. See [the access contract](docs/DATA_MODEL_AND_API.md#2-workspaceauth).

## Checks

```bash
npm test
npm run typecheck
npm run lint
npm run build
```

Migration 022 lets owners fill a missing business email during verification. In the local sandbox, use a fictional address ending in `.invalid`. Choose Email or Phone and email, select Owner verification and enter a current evidence date and internal reference. Use Update verification if the prospect was already scored. Recalculate the score and regenerate any pending draft. Approval or rejection closes email entry permanently. Phone-only internal review still works. Audits and simulations still require separate owner actions.

Migration 021 is required before enabling discovery or audit requests on this version. It checks for duplicate active discovery and missing job links or request events. Stop old request writers before the check. If it refuses to proceed, keep requests and workers paused and review the affected data separately. Never retry a provider submission based on a missing link. See [request recovery](docs/DATA_MODEL_AND_API.md#atomic-run-requests-021).

Migrations in `supabase/migrations/` are forward-only. Run `bash ai/scripts/quality-gate.sh --with-migrations` to replay 001–022 on disposable Docker Postgres, apply the seed and reapply 022. Run `supabase/tests/010_workspace_access.sql`, `supabase/tests/012_qualification_ranking.sql`, `supabase/tests/013_research_drafts.sql`, `supabase/tests/014_mail_sandbox.sql`, `supabase/tests/015_sandbox_pipeline.sql`, `supabase/tests/016_owner_controls.sql`, `supabase/tests/017_mailbox_connection.sql`, `supabase/tests/018_inbox_recovery.sql`, `supabase/tests/019_sales_board.sql`, `supabase/tests/020_operations.sql`, `supabase/tests/021_atomic_run_requests.sql` and `supabase/tests/022_verified_prospect_email.sql` via `psql -v ON_ERROR_STOP=1` on a disposable database as its administrator for rollback-only privilege and integrity assertions. The Postgres stubs have no GoTrue sessions. Separately test sign-in, refresh, logout, revocation and two isolated workspaces with disposable Supabase Auth and PostgREST. Use synthetic data and mocked jobs only.

Before any approved rollout, review the [migration prechecks](docs/DATA_MODEL_AND_API.md#access-migration-prechecks). Remote database work requires explicit approval. Only then use the Supabase CLI dry run (`npx supabase db push --dry-run`) to verify the intended migration list before any separately approved application (`npx supabase db push`). Never edit migration history or paste migrations into the SQL editor. A reversal requires a reviewed, environment-specific forward migration.

## Private qualification and ranking

Apply migration 012 to the isolated database and refresh the API schema before testing. In **Prospects**, open a business, record dated verification and review its qualification decision. Eligible records can be scored for internal review. The ranked list shows current scores only. Suppression requires explicit confirmation and applies across this workspace. See [the evidence and scoring policy](docs/QUALIFICATION.md) for the 90-day default, exclusion rules, required checks and limits. This feature makes no external requests and never authorises contact.

## Internal research and draft review

After migration 013 and a schema refresh in the disposable database, open a ranked prospect and choose **Generate research and draft**. Review the dated sources and the plain-text draft. Approval is for internal review only. Approval or rejection closes first-touch drafting for that prospect. The [local simulator and evidence rules](docs/RESEARCH_DRAFTS.md) require no new environment variables, provider, mailbox or worker. No message is delivered.

## Local test inbox

Use only a disposable loopback database and fictional records. Apply migrations 001 through 022 there and refresh the schema cache. Keep both workspace and application sending disabled. Set `APP_ENV=local`, `MAIL_FIXTURES=on`, a workspace slug beginning with `sandbox-`, and HTTP loopback URLs for the app and Supabase. The default is off. No mailbox credentials, external models, worker or schedule are needed.

1. Verify a synthetic company or LLP with a fictional email address ending in `.invalid` and an email or combined contact route. Score it and approve its generated draft internally.
2. From the prospect page choose **Approve first simulation**. The test inbox shows a receipt. A second click cannot create a second first message. The separate manual follow-up is limited to one per thread. The workspace cap is ten simulated deliveries per UTC day.
3. Choose a canned response and record it. Review positive messages at the top of the inbox. A human reply, bounce or manual stop blocks further simulations. An automatic absence notice alone leaves the follow-up available. A complaint or opt-out suppresses matching records in this disposable workspace. Corrections never restart the conversation.
4. For an uncertain result, refresh the log before retrying the same action. A partial log fails closed. Keep fixtures below the local API row limit (maximum 1,000 events). Turn `MAIL_FIXTURES` off after testing.

See [sandbox records](docs/DATA_MODEL_AND_API.md#local-mail-sandbox). This fixture exercise provides no authority to contact anyone or operate a real inbox.

## Meeting pipeline

Keep the local test inbox settings above. On the latest fictional interested response, choose **positive** and **Save review**. Open **Review opportunity**, then **Open opportunity**. The owner records the agreed time manually. Use London, Bangkok or UTC and a 15, 30, 45 or 60 minute duration. Ambiguous UK clock changes require UTC. This exercise permits historical entries, so use fictional dates and check them before saving.

**Record meeting and prepare brief** shows both local times, the offer, conversation, dated evidence, questions and cautions. For a meeting whose start time has passed, choose **Record call outcome**. Capture a fictional goal, scope and next action and select proposal requested, won or lost. This is one immutable rehearsal per prospect. Start with a different fictional prospect for another scenario. No email, calendar write, task activation or real CRM stage change occurs.

**Next actions** puts due proposal tasks first. Select a business to jump to the relevant card. Check the London and Bangkok times and download the private call brief if needed. An elapsed meeting needs an owner decision. No attendance is inferred. A proposal request allows a text brief and structured JSON inputs. Leave unknown fields blank. The separate transcript is excluded from both downloads. Completing a task and closing an opportunity are separate decisions.

An unfinished inbox scan pauses all sales cards until the local test owner acknowledges the final checkpoint. Review the [inbox procedure](docs/MAILBOX_INTEGRATION.md) first. A later opt-out keeps the affected case paused. Refresh the page to see changes. Previous downloads remain on your device.

The [pipeline contract](docs/DATA_MODEL_AND_API.md#local-meeting-pipeline) defines the counts, costs, limits and remaining release checks. Over 100 distinct positive prospects, the board fails closed. Return to the inbox if a new response pauses a case. The workspace remains private. Set `MAIL_FIXTURES=off` when finished.

## Discovery and audit recovery

Before an approved upgrade, check for active discovery and audit jobs from the old version. Finish or review them under that version so a crawl never mixes versions. Apply migration 011 before the new server and any separately authorised worker. Review existing dead letters and expired provider content first. Migration 011 defines service-only functions. Their first use can close unfinished measurements, queue scores or purge expired provider fields. It adds no scheduler.

A new search reserves one attempt before submission. A saved task can be polled at the cap. A staged page resumes local writes without another paid search. If submission is uncertain, check provider usage before requesting a new run. Search caps exclude separate enrichment calls. Website verifier `v2` treats HTTP 408 and 429 as inconclusive. HTTP 403 can establish reachability, never that the site was successfully crawled.

The prospect page offers **View evidence** for a stored finding, **Retry audit** for a failed eligible crawl and **Finish score from stored evidence** for interrupted measurements. A retry creates a new audit and can incur provider usage. Finishing a score never requests another measurement. See [job recovery](docs/AUDIT_SCORE.md#2-jobs) and [migration details](docs/DATA_MODEL_AND_API.md#campaign_runs-discovery-fields).

## Website audits (prospect → bounded crawl → evidence → findings)

Audits are deterministic and run in the background job worker; no LLM is involved in fetching or parsing (`ai/rules/no-llm-in-crawler.md`, enforced by `node ai/scripts/check-llm-imports.mjs --scan`).

1. On a prospect page with a `verified_website`, press **Run website audit**. `requestWebsiteAudit()` creates a `website_audit_runs` row and enqueues an `audit.run` job; a partial unique index prevents a second queued/running audit for the same prospect.
2. The worker fetches the homepage through the SSRF-safe fetcher (`src/audit/safe-fetch.ts`), reads `robots.txt` and up to three sitemap files, builds a prioritised frontier (services, service areas, contact, about, testimonials, gallery, blog first; a homepage menu parent such as "Areas We Cover" raises a page's priority; admin, auth, cart, search, tags, pagination, binaries and third-party hosts ignored; query strings and fragments dropped; URLs deduplicated on a slash-agnostic key while the fetch URL keeps the trailing slash the site links with, so no artefact redirects are recorded), then crawls up to `AUDIT_MAX_PAGES` same-site pages. Each page row is written as it is fetched and the crawl state (including the homepage link context) is persisted, so the job yields at its deadline and resumes.
3. Every successful HTML page yields evidence in `website_audit_pages` (`audit-crawler/v5`): title, meta description and their lengths, H1 count/text/empty count, H2 count and text, canonical, meta robots (noindex/nofollow), lang, viewport, word count, internal/external/tel/mailto link counts, stored links with anchor text, region and menu parent, forms, CTA count, JSON-LD count, schema types, structured-data presence, LocalBusiness/Organization schema detail (name, telephone, address, areaServed, geo, sameAs, ratings), breadcrumbs, NAP observations with provenance (phones, emails, postcodes, address candidates, business-name signals), social profile links, rendering mode, response time and bytes. Page roles (`homepage`, `service`, `location`, `contact`, `about`, `testimonials`, `gallery`, `blog`, `other`) come from a multi-signal deterministic classifier (path, H1/title pattern, schema type, breadcrumb parent, homepage navigation parent) whose decision is stored in `roleSignals`. No HTML is stored.
4. Finalisation computes the site summary (`site_summary_json`: HTTPS, redirect chain, robots/sitemap reachability, sitemap URLs, pages by role, location/service pages and service × location combinations, aggregated NAP and schema facts, duplicate title/meta groups, internal redirects, pages without inbound links within the crawl) and `website_audit_findings` from explicit rules (`audit-rules/v4`). Codes: `missing_title`, `missing_meta_description`, `missing_h1`, `multiple_h1`, `h1_empty`, `missing_canonical`, `page_noindex`, `missing_viewport`, `no_structured_data`, `title_too_short`, `title_too_long`, `meta_description_too_short`, `meta_description_too_long`, `duplicate_title`, `duplicate_meta_description`, `thin_page`, `broken_internal_link`, `internal_link_redirect`, `location_page_not_linked_from_homepage`, `service_page_not_linked_from_homepage`, `no_localbusiness_schema`, `localbusiness_schema_incomplete`, `no_contact_page_detected`, `no_service_pages_detected`, `location_pages_missing`, `nap_phone_missing`, `nap_address_missing`, `homepage_not_https`, `robots_txt_missing`, `sitemap_missing`, `client_rendered_site`. Rules, thresholds, evidence shapes and limitations are documented in [`docs/AUDIT_RULES.md`](docs/AUDIT_RULES.md). Findings carry severity, scope, evidence and rule version; they are not an input to the score. Rows written by older crawler versions stay readable and are never judged by newer rules.

5. The [challenge detector](docs/AUDIT_RULES.md#7-bot-challenge-and-interstitial-detection-srcauditchallenge-detectionts-rl-067) checks successful HTML and bounded 403/503 HTML. An unmarked error stays a failure. A high-confidence homepage challenge ends the run as `blocked` before further crawling. Three consecutive high-confidence secondary challenges end the crawl early. The report identifies partial coverage and retains valid evidence. The crawler never bypasses a challenge or schedules a retry.

Safety: scheme, credential, port, hostname and IP blocklists; DNS resolved and validated before every request with the connection pinned to the validated address (undici `connect.lookup`); redirects re-validated per hop and capped; timeouts, streamed byte caps and HTML-only parsing; same registrable domain only. Failures on one page never fail the audit; a homepage that cannot be fetched fails the run (transient network errors retry up to the job's attempt limit).

## Performance evidence and audit score (audit → PageSpeed → deterministic score)

After a website audit completes, two more background jobs run; neither can fail the audit itself. Details, rule table and weights: [`docs/AUDIT_SCORE.md`](docs/AUDIT_SCORE.md).

1. `audit.performance` measures the **homepage only** with Google PageSpeed Insights v5, once per strategy in `PERFORMANCE_STRATEGIES` (default mobile + desktop), behind the provider-neutral interface in `src/performance/provider.ts`. `PAGESPEED_API_KEY` is optional: the API is currently available without a key and a key is recommended for frequent automated use; quotas depend on the Google project and are not assumed by the application. One provider request per job invocation, at most two attempts per strategy and `PERFORMANCE_MAX_REQUESTS_PER_RUN` per audit. Normalized metrics land in `website_performance_observations` (category scores, lab metrics, field data when returned, provenance, attempts, safe error state); no Lighthouse JSON is stored. `PERFORMANCE_PROVIDER=none` skips this step.
2. `audit.score` computes `audit-score/v2` from stored evidence only (identical to `audit-score/v1` for every audit without challenge evidence; on a `blocked` audit only Performance is evaluated, so the result is always `insufficient_evidence` with no overall score): Technical SEO 25, Local SEO 25, Content/structure 20, Performance 20, Crawl/indexability 10. Every rule is `pass`, `partial`, `fail` or `not_evaluated`; evidence the system did not collect (no field data, client-rendered content, a crawl stopped at the page cap, pre-v3 evidence, an unavailable provider) leaves the denominator instead of scoring zero. A category with under 50% of its points measured is withheld; the score is `complete` only when overall coverage is at least 70% and every category was scored, `provisional` (internal only) when coverage is at least 40% but either is under 70% or a category was withheld (for example Performance after a total PageSpeed failure; missing CrUX field data alone does not withhold it), and `insufficient_evidence` with no overall number under 40%. The row in `website_audit_scores` keeps the full per-rule breakdown and is immutable: a future scoring version adds a row, it never rewrites one.
3. The prospect page shows the overall score and its status, the five category scores, mobile and desktop performance, field-data availability, coverage and the scoring version. Audits completed before these jobs existed can be measured and scored with the "Measure performance & score" button. No AI is involved anywhere in this path.

## Client-facing audit report

`/audits/<auditRunId>/report` renders one stored audit as a printable, client-readable document: header with the overall score, its status and evidence coverage, five category scores with a deterministic summary line, key findings, what is working well (passing rules only), Local SEO, website structure with the crawl scope, mobile and desktop performance, and a collapsed per-rule score breakdown. Open it from **View client report** on the prospect page (shown for completed and blocked audits). Details: [`docs/AUDIT_REPORT.md`](docs/AUDIT_REPORT.md).

- Read-only view over stored evidence (`src/data/audit-report.ts` → pure model `src/report/model.ts` → components `src/ui/audit-report/`). No audit is run, no score is recalculated, and no LLM or generated copy is involved; wording is a static lookup (`src/report/labels.ts`) and these paths are covered by the LLM-import scan.
- A provisional score always carries the word "provisional"; insufficient evidence shows no number; a `blocked` audit shows "Audit blocked" with the detection provenance and "Not evaluated" for crawl-based categories, never zero. Reports of audits made with an earlier crawler, rules or scoring version carry a version notice; stored results are shown unchanged.
- Good / Needs improvement / Poor ratings appear only for metrics that have a threshold in the scoring engine (LCP, CLS, TBT, INP). The Lighthouse score and other metrics are shown as measured.
- Print with the browser's **Print / Save as PDF** (A4 print stylesheet; no server-side PDF). When exporting a client PDF from Chrome, open **More settings** and untick **Headers and footers**, otherwise the browser prints the date, page title, page number and the internal URL on every page. This is a browser setting, not something the page's CSS controls.
- Contact details are reported as detected / not detected / not evaluated with counts; raw phone numbers, email addresses, street addresses and postcodes are never shown.
- Only a verified active workspace owner may open or print a report. URLs stay internal. No share links or public renderer are enabled. External communication, including sending a PDF, requires separate approval.

## AI engineering library

Model-agnostic guidance for coding agents (Claude Code, Codex, Cursor, Windsurf, Gemini) lives in [`ai/`](ai/README.md): skills, standing rules, checklists, examples and scripts. `AGENTS.md` remains the constitution; `CLAUDE.md` and `.claude/` are thin Claude adapters. Before reporting any change complete, run the repository quality gate:

```bash
bash ai/scripts/quality-gate.sh            # tests, typecheck, lint, build, LLM-import scan
bash ai/scripts/quality-gate.sh --with-migrations   # also validates migrations on Docker Postgres 16
```

## Business discovery (campaign → candidates → prospects)

Discovery runs as durable background jobs stored in Postgres (`jobs` table). Nothing long-running happens inside a web request.

1. Add `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD` and `JOB_RUNNER_SECRET` to `.env.local` (all server-side only; see `.env.example`). `GOOGLE_PLACES_API_KEY` is only needed when `DISCOVERY_PROVIDER=google_places`. `DATAFORSEO_MODE` defaults to `standard` (cheapest, queued); set `live` for an on-demand run that answers in seconds.
2. Create a campaign with at least one category and one location, open it from the campaigns list, and press **Run discovery**. This creates a `campaign_runs` row and enqueues a `discovery.run` job.
3. Processing is a separately authorised machine operation. The worker uses `POST /api/jobs/run`. Both `GET` and `POST` require a bearer credential matching `JOB_RUNNER_SECRET`. The manual batch button and action are unavailable in all environments because one worker batch may span workspaces. An owner session cannot run the queue.
4. Each search page stores deduplicated `discovery_candidates` and enqueues one `candidate.resolve` job per candidate. Resolution verifies the official website (provider hint + HTTP probe), matches existing prospects by source reference, verified domain, then phone, and otherwise creates a prospect with per-field provenance in `prospect_field_evidence` and a `prospect_website_verifications` record.

### Discovery providers

`DISCOVERY_PROVIDER` selects the adapter behind `src/discovery/provider.ts`. Only the selected adapter's credentials are required.

| Provider | Value | Credentials | Enrichment calls |
|---|---|---|---|
| DataForSEO (default) | `dataforseo` | `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD` | none during discovery |
| Google Places (fallback) | `google_places` | `GOOGLE_PLACES_API_KEY` | one Place Details call per surviving candidate |

**DataForSEO** (`src/discovery/providers/dataforseo.ts`) is the primary provider. It only ever calls the Google Maps SERP endpoints below and the My Business Info lookup; it never asks DataForSEO to crawl a website. Website audits and verification stay in our own deterministic crawler/probe.

- Discovery: one Google Maps SERP task per category × location unit, body `{ keyword: "<category> in <location>", location_code: <country code, GB = 2826>, language_code: "en", depth: DATAFORSEO_MAPS_DEPTH, device: "desktop" }`. `DATAFORSEO_MODE` picks how it runs:
  - `standard` (default): `POST /v3/serp/google/maps/task_post` with `priority: 1`, charged at post time ($0.0006 per page of 100 results). The run job stores the task id in its cursor and returns to the queue; each later invocation issues a free `GET /v3/serp/google/maps/task_get/advanced/{id}` until the result is ready (typically minutes, target under 45). Retrieval calls do not count against the request cap. A task still pending after `DISCOVERY_TASK_TIMEOUT_MINUTES` fails the run.
  - `priority`: the same workflow with `priority: 2` ($0.0012 per page) and a shorter poll delay.
  - `live`: `POST /v3/serp/google/maps/live/advanced` answers synchronously in seconds ($0.002 per page). Use it for manual/on-demand runs.
- Each `maps_search` item (ads are dropped) maps to a candidate from `title`, `address`, `address_info.{city|borough,zip,region,country_code}`, `place_id` (falling back to `cid`), `category` + `additional_categories`, `url`/`domain`, `phone`, `latitude`/`longitude`, plus ranking context kept apart from identity: `rank_group` (organic position), `rank_absolute` (position including ads) and the listing's `rating.value`/`votes_count`. Photos, opening hours, rating distributions and review text are not mapped or stored. Because contact fields arrive with the search, candidates are stored with `enrichedAt` set and `candidate.resolve` reuses them; there is no Stage 2 call.
- Ranking intelligence: every ranked candidate on a page adds one row to `local_rank_observations` (run, unit, provider reference, position, absolute position, rating, review count, observed time), linked to the prospect once resolved. Repeat runs add new observations without re-creating candidates or prospects. These rows are our own measurement, are not purged, and are not yet used by the Opportunity Score; they exist so a later local-SERP-visibility job can read them.
- Pagination: the Maps endpoint has no cursor; the whole `depth` (20–700, billed per 100) arrives in one response and the adapter never issues a second request for the same unit. `DISCOVERY_MAX_PAGES_PER_QUERY` therefore only affects Google Places.
- Re-fetch after purge: `POST /v3/business_data/google/my_business_info/live` with `keyword: "place_id:<ref>"` (or `cid:<ref>`), one live request ($0.0054) for one candidate, used only when the stored content has expired and been purged before resolution.
- Cost and caps: a campaign run stops at the candidate cap (`daily_candidate_cap` / `DISCOVERY_DEFAULT_CANDIDATE_CAP`) or the billable request cap (`DISCOVERY_MAX_REQUESTS_PER_RUN`, lowerable per campaign through `settings_json.max_requests_per_run`), whichever comes first, and records `provider_requests`, `provider_cost_usd` (sum of DataForSEO's reported task cost) and `provider_mode` on `campaign_runs`. Roughly: 100 prospects ≈ 1–2 requests, 1,000 ≈ 12–15, 10,000 ≈ 120–150; at standard rates that is under $0.10 for 10,000 listings, about $0.30 live.
- Location is passed inside the keyword against the country-level `location_code`, which avoids brittle matching of free-text town names against DataForSEO's location list. `DATAFORSEO_LOCATION_CODE` overrides the code when needed.

**Google Places** (`src/discovery/providers/google-places.ts`) is an optional fallback selected with `DISCOVERY_PROVIDER=google_places`; it is only constructed when selected, so the application boots and runs discovery without any Google Cloud credentials.

Google Places cost control (two-stage discovery): Google bills each Places request at the highest pricing tier of any field in its field mask, so the adapter never asks a broad search for contact fields.

- Stage 1, Text Search (`places:searchText`), one request per page of up to 20 places, field mask `places.id,places.displayName,places.formattedAddress,places.addressComponents,places.primaryType,places.types,places.businessStatus,nextPageToken` (Pro tier). Candidates are stored with `candidate_website_state = unknown` and no phone.
- Stage 2, Place Details (`places/{id}`), one request per candidate, field mask `id,displayName,formattedAddress,addressComponents,primaryType,types,businessStatus,websiteUri,nationalPhoneNumber,internationalPhoneNumber` (Enterprise tier). It runs inside `candidate.resolve` only for candidates that survived in-page dedupe and the known-candidate check, were not rejected on Stage 1 data (missing name, permanently closed), and are not already attached to a prospect by source reference. Retries reuse the stored enriched content, and a purged candidate is re-fetched with this same single call.
- `DISCOVERY_ENRICHMENT_MODE=inline` switches Text Search to the Stage 2 field mask (Enterprise tier per page) and skips Place Details entirely. Text Search is billed per page, not per place, so for territories with few duplicates this is usually the cheaper option; `two_stage` wins when most candidates are rejected or already known.

Provider retention (both providers): Google place IDs are kept as durable source references in `prospect_source_refs` with the originating provider; all other candidate content carries `expires_at` and is cleared by `purge_expired_discovery_content()` (run automatically at the start of every job batch). Ranking observations are retained. Names alone never merge prospects; name-and-locality collisions are flagged `ambiguous` for review.

Website states: `verified_website`, `unverified` (URL known but not confirmed), `likely_no_website` (single negative signal), `verified_no_website` (two independent negative sources or operator confirmation). The discovery provider is selected with `DISCOVERY_PROVIDER` and implemented behind `src/discovery/provider.ts`.

## Isolated crawler staging

See [the staging procedure](docs/ISOLATED_STAGING.md). The Cloudflare application queues work. A private Node 24 process executes one job per manual invocation. It never listens for HTTP. The legacy polling command and machine endpoint belong to the integrated Node environment only. Do not run them in staging.

## Sales operations · local candidate for Sprints 7–10

Use the local test inbox configuration above and migration 020. Start at /operations. The owner can still pause local simulations if either dashboard panel times out. Compare first-touch windows and open the Agent control centre to check the queue. The [incident procedure](docs/SALES_OPERATIONS.md) covers safe local retry and recovery.
Plan one follow-up review in the inbox. The due date is 09:00 London time after the selected weekdays, excluding weekends only. A planned touch needs manual approval on or after that date during the weekday 09:00–17:00 UK window. There is no background sender. A manual stop, objection or genuine reply takes precedence. A workspace pause leaves incoming objections available. A draft campaign may be rehearsed locally. Paused and completed campaigns veto touches. Every linked campaign cap and the ten-touch workspace cap use UTC days.

Review interest as positive. The meeting pipeline offers a local wording suggestion for owner editing and internal approval. After a proposal request, record the confirmed constraints, a fictional transcript if supplied and the next review date. Download the internal text brief and record the final win or loss. An outstanding task stays visible until explicitly completed, even if a deal closes. No calendar entry, customer document or message is sent.

Gmail is a separate offline connector contract with injected HTTP only. It defines OAuth authorisation, exchange and refresh, profile verification, draft and send request formats, history pages and individual plain-text messages. No active OAuth route, stored grant, production transport or polling. Gmail quota usage would depend on method and account terms. Tests consume no Google quota. See [release checks](docs/SALES_OPERATIONS.md).
