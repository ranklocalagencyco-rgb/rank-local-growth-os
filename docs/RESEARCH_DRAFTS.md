# Private research and first-touch drafts

Open a ranked prospect and choose **Generate research and draft**. This is an owner-requested, local simulation. It does not browse the web, use a hosted model, schedule a job, create a mailbox draft or contact anyone. There is no new credential or cost. Keep `SEND_MODE=disabled`.

## Owner review

1. Read the business verification, suggested offer and first-touch text. The owner-confirmed service fit determines the offer. The local selector chooses one observation and one question. No prices, revenue predictions, rankings or performance promises are supplied.
2. Compare every claim with its dated proof. Open **Source records and versions** for the precise source IDs and recipe. Review the underlying audit or verification if more context is needed.
3. **Approve for internal review** preserves the validated draft for private use. **Reject draft** hides the text. Either choice is final for this prospect, including after rescoring. Neither decision grants permission to contact anyone.
4. If an undecided draft becomes stale, check the new evidence and recalculate the opportunity score if necessary. The current record may then support a replacement. An earlier approval never carries over. A suppression, expired evidence, unsupported text or an unavailable check prevents review.

## Evidence and wording

The same owner, workspace, freshness and [qualification policy](QUALIFICATION.md) apply at generation, display and review. The server requires a current saved opportunity score. The SQL snapshot binds its ID and evidence revision, scoring policy, research version and selected audit evidence. The renderer also recomputes the score and checks the exact current policy and dates.

- For an audited site the selector prioritises a missing contact page, service page, location page or LocalBusiness structured data. Findings must match the current run, workspace, prospect, rules version and evaluated HTML sample. The sample must contain 1–50 pages and cannot exceed successful HTTP responses. The wording describes what the automated check detected in that sample. A complete audit without an eligible finding can support a dated sample description only.
- The renderer can mention an independently verified canonical domain after a conservative format check. It falls back to generic wording for unsupported domains. No business name or salutation is inferred from untrusted listing text.
- A verified absence supports a dated, qualified observation that the check may have missed a website. Unknown or likely absence stays ineligible. No audit result is invented.
- Offers are a first website outline, website checklist or local search checklist. The only first-touch output is a plain-text subject and body with one question.

## Boundaries and integrity

`src/ai/model-router.ts` hashes canonical nested JSON with SHA-256. Object order is irrelevant, array order and nested evidence values are significant. `research/v1` and `first-touch/v1` use `local` / `mock-selector/v1`. The selector sees only bounded typed facts and IDs. No raw names, contact details, scraped text, URLs, source notes or HTML enter its input. It may return only a supported angle, offer and exact evidence ID list. Strict validation rejects extra fields, fabricated numbers, mismatched IDs or unexpected model provenance.

The server renders all prose and dates directly from checked evidence. On every read and review the entire saved package, including subject, body, sources, rule choices, numbers, claims, digest and versions, must match a fresh reconstruction. A browser can submit only the prospect ID, revision and, for a decision, the draft ID. Business state and approval are never derived from query-string success flags.

Migration 013 adds two service-only, append-only tables. The mutation RPC serialises owner decisions with the existing qualification and suppression lock. It checks the current revision, prospect, active owner and exact saved draft before recording a decision and an activity event together. A deterministic draft ID and unique keys prevent duplicates on replay. No delivery state, sales stage, audit or report is changed.

## Disposable verification

Run `bash ai/scripts/quality-gate.sh --with-migrations` and the rollback-only `supabase/tests/013_research_drafts.sql` on isolated PostgreSQL. The SQL test covers service-role grants, replay, stale decisions, scope, suppression and final rejection. The TypeScript tests exercise the model, hostile content, mismatched evidence, wrong credentials and stored-copy integrity. Use only synthetic prospects for browser checks. Confirm that a stale tab cannot approve a replaced draft, approved and rejected prospects cannot generate another first touch, and no state permits sending. Live deployment and any future delivery workflow require separate authorisation.
