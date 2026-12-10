# Activation and operational checks

`GET /admin/funnel` and `GET /admin/operations` require a verified account and the existing owner allowlist. The owner UI is under **Воронка и сбои**. No customer email, password, code, arbitrary client payload or full referrer URL is stored in product events.

The 30-day activation cohort includes new accounts with a recorded registration. Each stage requires a preceding stage in time. Scheduled scans may complete a project, but never count as a report view or a visit. Payments are independent because they can precede activation. Report views require a visible completed report and server-side ownership validation. The first view of each project is deduplicated. There is no invented historical backfill.

Public-page source totals count client identifiers, not verified people or Search Console clicks. Visits from authenticated browsers are excluded. Blockers, copied tabs and bots affect these estimates. Admin emails, the owner's Gmail plus aliases and `ANALYTICS_EXCLUDED_EMAILS` are excluded from the account cohort. The current supported fixed categories and first-touch model are documented in [ACQUISITION.md](ACQUISITION.md); adding a category never reclassifies historical traffic.

`GET /health` checks the database, Redis queue, an available worker and whether the queue is paused. It returns 503 on failure and bounds dependency checks to four seconds. It does not expose customer records. `/admin/operations` additionally reports recent mail acceptance/failures, persisted scanner failures and projects pending/processing more than twenty minutes. An idle scanner is healthy. Provider acceptance is not evidence that an email reached the inbox; use an owner-controlled mailbox to test real delivery.

`node scripts/operations-probe.cjs` runs read-only probes using the application's environment. It prints only aggregate status and opaque failure IDs and exits nonzero for an outage, stalled project, recent scanner failure or failed mail operation. Never print environment variables or raw application logs in alerts.

## Deployment and recovery

The additive `20261206210000_product_events` maintenance migration is checksum-tracked and runs before the app starts. Back up PostgreSQL before deployment. Existing installations must keep using the maintenance runner; do not reset or replay the historical baseline. The new table is compatible with rolling back application code and can remain in place. Preserve proxy configuration and credentials.

Validate registration using a unique owner-controlled test address, receive and consume its real mail code, verify session ownership and reject code replay. Use an isolated database for scanner mutation/charging tests. Test-only accounts must remain excluded from cohort metrics.
