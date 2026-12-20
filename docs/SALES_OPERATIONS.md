# Private sales operations

## Local verification

Run the migration quality gate and all SQL assertion files on disposable PostgreSQL only. Repeat the new migration. Sign in as a synthetic owner, check the inbox, meeting pipeline and operations at phone and desktop widths. Deny access to an analyst or another workspace. Test a simultaneous approval, an early review, a paused campaign, an objection while paused and an interrupted sync. Keep SEND_MODE disabled.

The numbered sprints here follow the repository backlog. The earlier six development branches already included parts of these features. A passing local test does not close the production milestones.

## Interruption and recovery

1. Pause simulations in Operations. Keep the external transport and runner disabled. Preserve stop records, approval IDs and message references. Do not retry an uncertain POST.
2. Inspect the latest switch, pending cursor and job status. Check the correct workspace and mailbox identity. A cursor mismatch must stop the import. Restart a held synthetic page from the stored position and reuse message IDs. An expired history ID needs a separately reviewed full resync. Keep the hold active.
3. Review opt-outs and complaints before resuming. Do not bypass them by changing a decision or recreating a lead. If a credential is suspected exposed, keep the integration disconnected and have the owner revoke access through the provider.
4. Restore only in a fresh isolated database. Apply 001 through 020 in order with the reviewed staging hardening after 013 where applicable. Restore parents first and preserve owner_actions.seq with OVERRIDING SYSTEM VALUE. Reseed its sequence above the restored maximum. Compare every row and permission, verify no claimable jobs and recheck session revocation. Never restore a synthetic mailbox into a hosted database.
5. Only resume local simulations after reviewing the cause. Deployment, hosted migration, provider connection, live email and scheduled tasks require separate authorisation.

## Agent control centre

Open /operations as the local workspace owner. Check the time of the snapshot, inbox status and daily allowance. The simulation switch controls test touches. It does not stop discovery workers. Keep background execution off. Reconcile objections before resuming. A held inbox also blocks resume and score recovery at the database, including a submission from an older tab.

For a running job with a missing lock time or a lock over ten minutes old, confirm the previous worker has stopped. Review the stored job ID in the correct workspace and check for existing results before any approved worker run. A dead letter requires investigation. Never replay a provider request or reset retry attempts from this page.

Only failed, delayed audit scoring on existing local evidence can be made due early. The action changes the due time once. It neither runs the calculation nor starts a worker. Confirm the activity entry and refresh the job list after a lost response. A stale request must leave the job alone. A missing or inconsistent report hides retry actions. The report and job health load in parallel. Each has a two-second limit after owner verification. If either is unavailable, the owner can still pause simulations once the switch loads. Refresh and confirm the saved pause before investigating. Resume and score retry stay hidden until both panels agree with the switch and the inbox is clear. If the switch itself is unavailable, do not assume simulations are paused.

## Limits and release review

- /operations sales reporting accepts up to 100 historically positive prospects and 100 open follow-up reviews. The inbox retains its separate 1,000-row log limits. Job health and the emergency switch read independently. Refresh after changes. Segments overlap. Scores are latest recorded, not estimates of conversion probability.
- The Gmail adapter belongs in the mail namespace because its messages and cursors are independent of discovery. Its simulated HTTP boundary has no network default. For a future account review, verify consent, requested scopes, a server-side token vault, revoked grants, reliable thread binding, duplicate protection, reconciliation, multipart messages, and retention and deletion requirements. Restrict scopes further if remote drafts are omitted. No real mail or client data was used.
- Template selection is local and bounded. No paid AI, inferred price or external proof. Do not use the fixture classifier for real messages. Get a separate data-use and outreach review before any live activation.
- Test hosted Access, rollback, database backups, protected origins, load, provider quotas and spend limits independently. Do not apply the local fixture migration to the existing audit-only host.
