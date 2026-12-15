# Tag helper usage measurement

`POST /events/tag-helper` records anonymous use of the local guide utility. It is
separate from CTA clicks, account creation and successful Behance scans. No schema
migration or historical backfill is required.

## Fixed request boundary

The endpoint uses the existing anonymous rate policy: 20 requests per 60 seconds.
The accepted body is:

```json
{
  "visitorId": "11111111-1111-4111-8111-111111111111",
  "path": "/guides/kak-pravilno-podbirat-tegi-na-behance",
  "action": "prepare",
  "source": "direct",
  "landingPath": "/",
  "internal": false
}
```

`visitorId` is a client UUID; `source` uses the existing fixed allowlist, including
`dsgners`, `dsgners-case-presentation`, `dsgners-uiux-query-selection`, `dsgners-coffee-tags`, `behance` and `dprofile`. `action` is exactly `prepare` or `copy`. `path` is exactly the single
guide above, without a trailing slash, query or fragment. `landingPath` is optional
and uses the existing public-path bounds; optional `internal` accepts actual JSON
booleans, not strings/numbers coerced by implicit conversion. Invalid defined
context returns 400. Unknown fields are stripped by the production whitelist,
not forwarded to persistence, and are not themselves a 400 response.

The frontend must send no raw tags, input, prepared output, count, UTM, referrer,
email or arbitrary metadata. The server constructs only fixed events:

| action | ProductEvent.name |
| --- | --- |
| prepare | TAG_HELPER_PREPARED |
| copy | TAG_HELPER_COPIED |

`entityId` is the fixed guide path, `attributionKind` is `client-utility`, and the
dedupe key is `public-v3:<trafficClass>:<name>:client-utility:<visitorId>:<fixed-path>`. Repeated requests
do not increase an action counter or replace the first event's source/time/landing.
The existing client UUID expires after 30 days; backend dedupe is not a daily
bucket. Copy can be recorded without a recorded prepare if an earlier request
was lost. These are associations with recorded client events, not verified people
or proof that preparing/copying changed a Behance project.

An ordinary persistence failure is best-effort and must not interrupt the utility.
Explicit `internal:true` marks existing events after insert/dedupe and returns 503
if persistence cannot be confirmed. Existing internal markers stay sticky. This
endpoint never creates PAGE_VISIT, REGISTERED or CTA_CLICK, claims an account,
changes existing source/landing metadata, or performs a Behance/API scan.

## Existing acquisition cohort

`GET /admin/funnel` adds numeric `tagHelperPrepared` and `tagHelperCopied` to
`acquisition.groups[]` and `acquisition.totals`. The `first-touch-30d` model, normal
stages, conversion denominators, payment counts and separate CTA rows remain
unchanged. These two fields are utility usage counts, not new funnel stages.
Older clients can ignore them; newer clients should tolerate their absence on an
older backend. Deploy backend support before sending the new endpoint requests.

Each field counts distinct eligible client UUIDs once per action. The browser's
earliest valid observed PAGE_VISIT must be in the existing 30-day visit cohort;
its original source/landing owns the group, even if a later request declares a
different source. The first valid utility event must be at or after that page
and no later than the report time. First observations/actions are selected before
the reporting time filter, so later duplicates cannot rejuvenate an aged-out
cohort. Registration is not required for these usage counts.

Without a valid PAGE_VISIT, client-declared utility activity does not manufacture
a visitor or enter the observed cohort. Existing QA/admin email policy and all
sticky internal visitor markers exclude both denominator and utility counts,
including a concurrent internal marker visible in the read-only snapshot. An
anonymous visitor cannot be identified as a known internal account until there
is a valid linkage or explicit marker. UUIDs and source labels are untrusted
client measurements, not authentication or proof of a real external reader.

The report remains READ ONLY / REPEATABLE READ. The admin business summary has no
catch-all ProductEvent usage total; its user/project/payment definitions are
unchanged. No real events, registrations, emails, scans or purchases are needed
for release verification.
