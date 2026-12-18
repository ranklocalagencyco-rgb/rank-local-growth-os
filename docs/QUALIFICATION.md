# Private qualification and ranking

An opportunity score helps an owner decide what to review next. It cannot approve contact, predict revenue or advance the sales pipeline. No worker, provider, company lookup, AI model or sending integration runs as part of qualification. Keep `SEND_MODE=disabled`.

## Owner workflow

1. Open **Prospects** and select a business. In **Business qualification**, record the entity, trading status, client status, service, territory and verified business contact route. Use **Unknown** when evidence is missing. **None confirmed** is an explicit check that earns no contact points.
2. Supply the observation date and an internal source reference. Use 3–80 letters, digits, spaces, dots, underscores or hyphens, beginning with a letter or digit. Avoid names, URLs, contact details and provider content. The optional UK number accepts eight digits or two letters and six digits. The form cannot replace an existing number. Select a trading duration only when the same dated reference supports it.
3. **Save verification** records the owner's observation. A Companies House reference can record entity evidence, but registration alone cannot confirm active trading. No external lookup is performed. A new verification supersedes earlier evidence while preserving the history. Check every input again before saving.
4. **Calculate opportunity score** appears only for eligible evidence. Review all five contributions and dates. Open **Ranked prospects** for the current list. A stale form must be refreshed. Failed checks withhold ranking. New sources, changed identity, elapsed dates and changed scoring policy can require verification or scoring again.
5. For an objection or a do-not-contact instruction, select the reason, check **Confirm suppression** and choose **Suppress prospect**. There is no automatic expiry or reversal. A matching business cannot be verified, rescored or ranked through this workflow.

## Decision policy

Suppression takes precedence. Archived records, won deals, active clients, inactive businesses, sole traders, unincorporated partnerships, and records outside the confirmed service or territory are excluded. Matching duplicate identifiers, a missing stable identity, changed identity, ambiguous corporate form, unknown trading, client status, territory, service, contact route or stale inputs require manual review. The current target is UK limited companies and LLPs. Only dated, owner-verified active trading can qualify. These conservative product rules make no assessment of the legal basis for outreach.

`QUALIFICATION_FRESHNESS_DAYS` is an integer from 1 to 365 with a provisional default of 90. Age uses inclusive UTC calendar days. Future, invalid and missing dates fail the relevant check. A current `v2` website verification must match the canonical business. A verified absence of a website requires a website-service fit and no conflicting domain or URL. A likely absence earns nothing and stays in review.

For an existing website the latest run must match the current domain, crawler and rules. Require a completed run with successful pages, zero failed pages, no detected challenges and no remaining frontier. Failed pages, even broken links, route the business to manual review. Require a fresh, complete `audit-score/v2` with at least 70% evidence coverage, matching the scoring sufficiency rule. A complete 93% result can qualify. Missing, provisional, blocked, older-version or insufficient evidence is never interpreted as weakness. Stored audit results and printable reports remain independent.

## Opportunity score v1

The server recomputes `opportunity-score/v1` from stored evidence on every decision and list read. Higher scores sort first. Equal totals sort by descending digital gap, then ascending prospect UUID. The default evidence window and these weights are operating assumptions for review. A rule change requires a new score version.

| Contribution | Maximum | Evidence and calculation |
| --- | ---: | --- |
| Commercial strength | 25 | Owner-confirmed trading earns 15, corporate form 5 and documented trading for at least three years 5. Unknown duration and under three years receive no bonus and have separate explanations. |
| Digital gap | 35 | Verified absence earns 35. Otherwise round `(100 − website quality) × 0.35` to the nearest whole point. |
| Reachability | 15 | Owner-confirmed business phone earns 8 and email 7, provided those routes are present. This grants no permission to use them. |
| Service fit | 15 | Confirmed website or local SEO fit earns 10 and target territory 5. |
| Timing | 10 | A business check no more than 30 days old earns 10. Older evidence inside the configured window earns 5. |

## Data and safety

Migration 012 adds `prospect_qualifications` and `opportunity_scores` with RLS and SELECT/INSERT grants for the service role only. The server authenticates each owner on the configured workspace. No browser role can call the RPCs. A scoped snapshot combines current prospect details, identifiers, suppression, latest verification, current website check and latest audit with its own quality score. A digest of the current evidence ties scores and form submissions to that exact revision. The list keyset-pages through all results, even when the API row cap is below 100.

`qualification_snapshot` checks direct status and workspace-wide matches on prospect ID, trimmed lowercase email, normalised phone, website domain, company number and provider reference. Explicit domain suppressions also cover email domains. Suppression retains hashes for later matches. Shared identifiers trigger conservative review or exclusion. A new import with no matching identifiers cannot be linked by this mechanism. No free-text name matching occurs. The check applies to qualification across campaigns. The pre-existing discovery and audit workers are unchanged. Separate import, enrichment, draft and send preflights remain necessary before any automated outreach.

`record_qualification` serialises owner decisions per workspace and rechecks membership, current revision and suppression in the write transaction. The server supplies the verified actor, workspace, validated evidence and recomputed points. Each write includes a scoped activity event. Replayed forms cannot create a second decision for the same inputs. A score references the qualification and website verification, and where applicable the exact audit run and score. Explanations retain all five rules, points, maxima and dated evidence links. Only scores matching the current policy, revision and recomputed contributions appear. The old CRM score cache has no authority. Historical scores cannot bypass a later exclusion.

## Verification before any approved rollout

Use a disposable database only. Validate migrations 001–012 with the standard Docker gate, seed, reapply 012 and run `supabase/tests/012_qualification_ranking.sql` with error-stop enabled. The SQL test rolls back synthetic fixtures and checks role grants, foreign and stale input, owner writes, policy replay and reimport exclusion. Check that no existing records conflict with the new composite keys, refresh the disposable API schema and test two isolated workspaces. Run the TypeScript regressions and exercise the browser workflow using mock evidence. Recheck suppression after scoring and on reimport. Verify the printed report and the pipeline remain unchanged. Deployment, live data work, provider use and outbound activation require separate approval.
