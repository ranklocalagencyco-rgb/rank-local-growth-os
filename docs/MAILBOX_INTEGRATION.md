# Mailbox integration rehearsal

The development adapter remains disconnected. No routes, real credentials, job handlers, polling, schedules, or transport defaults are installed. Production configuration refuses enabled mail or fixture mode. The owner entry point requires a fictional mailbox and callback and a loopback database. Keep all tests synthetic.

## Connection and recovery

- Start with a verified owner, a fresh synthetic 32-byte key, fixed server-side client and expected address, and an injected mock. Never accept these inputs from request parameters. Each transition repeats the owner and session checks.
- Use a new handler on callback. A five-minute state is bound to the owner session. Its verifier and the long-lived grant are encrypted separately using AES-256-GCM with fresh IVs and contextual authentication. Consume state once before exchange. Restart consent after an ambiguous exchange. No access token is persisted.
- Accept only an explicit gmail.readonly grant and an exact mailbox match. The grant stays on hold. Refresh rotates the encrypted record using its revision. A stale response cannot replace a newer grant. Starting replacement immediately invalidates the old grant, even if the flow expires. Repeat the owner, session and revision check after token exchange and before the profile request. Local disconnect erases the grant and pending flow. It does not revoke provider consent or invalidate existing in-memory access tokens. No hosted key or secret rotation process exists yet.
- Recovery lists 25 references per page including spam and trash. Keep a persistent hold before importing. On history expiry, capture the profile history ID, scan known threads and catch up from that ID. Compare positions atomically and deduplicate by mailbox and message. All inbound messages must stop the thread before classification. Use a separate production store. The mock store and fixture classifier are unsuitable for live mail.
- Nested UTF-8 plain parts are supported. HTML-only, malformed, unsupported or oversized messages need review. Read-only reconciliation checks a single sent result against the exact Message-ID, From, To and expected thread when provided. Missing, ambiguous or conflicting evidence must remain on hold. Never retry delivery on that basis.

## Sprint 8 synthetic inbox

Use a fresh sandbox workspace on disposable loopback PostgreSQL with fixtures enabled and sending disabled. The connection rehearsal above runs separately with fixtures off. There is no live bridge between them.

1. Inject a synthetic provider into syncRehearsal with the exact fictional profile owner@<workspace UUID>.invalid. Draft UUIDs identify threads. Only canned bodies from .invalid senders are accepted. Unknown threads are skipped. Unsupported known mail stays queued. Process the remaining references on that page before investigating. Later pages stay held until the unresolved message can be read. A known inbound ID requires a matching receipt before removal. Outgoing items require an explicit disposition from the synthetic transport. A mix of interest and refusal triggers a stop regardless of import order. The display uses ingestion order. Verify provider timestamps before any hosted use.
2. Reinvoke manually on interruption. The stored position wins over the initial cursor. The database holds the inbox before profile access, persists page references before message reads, and rejects stale writers. Lost ingest responses are safe to replay. A slow page yields a batch of remaining IDs. Expired history starts a held full scan followed by incremental catch-up.
3. Inspect the test inbox and owner activity. Check opt-outs and complaints before any acknowledgement. Only a separate owner decision in the local test harness may call inbox_step with accept and the final review revision. The application never releases the hold automatically. No release route or job is installed.
4. A pending request cannot be recalled. The pre-profile check blocks revocations observed before dispatch, and the final revision check prevents stale responses restoring a grant. The local tests do not establish hosted session behaviour.

## Before hosted work

1. Verify backup and restoration of the target, including Auth. Rehearse revocation and rollback. Review a migration plan confined to the intended feature set. Never apply the entire development directory to the existing production or audit staging database. Preserve the staging-only hardening after 013.
2. Obtain separate approval for private hosting, Google consent, vault management and any test account. Review scope eligibility, retention, privacy and outreach policy. Add an exact registered callback, deny cross-origin starts and exclude callback queries from logs and referrers. Test provider revocation and key rotation.
3. Implement a durable thread map and recovery store with suppression, inbox review and deletion handling. Verify duplicate and out-of-order events. Keep the delivery path disconnected until a separately reviewed claim, approval, quota, suppression and reconciliation ledger is tested under concurrency. A read-only grant never authorises delivery.
4. On a mismatch or outage, maintain the hold. Revoke access at the provider if appropriate, erase the local connection, preserve objections and audit evidence, and require manual review before reconnecting.

References consulted on 20 December 2026

- https://developers.google.com/identity/protocols/oauth2/web-server
- https://developers.google.com/workspace/gmail/api/auth/scopes
- https://developers.google.com/workspace/gmail/api/guides/sync
- https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list
- https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages
- https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.history/list
