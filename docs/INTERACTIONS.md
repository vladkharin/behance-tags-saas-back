# CTA interaction measurement

The content/activation release adds an independent `interactions` projection to
`GET /admin/funnel`. Existing `acquisition`, traffic and stage contracts remain
unchanged. This projection measures associations after recorded CTA requests;
it does not establish a causal effect, count all button presses, or identify
unique people.

The guide's tag helper uses the separate [TAG_HELPER.md](TAG_HELPER.md) endpoint
and fixed utility events. Prepare/copy actions do not create CTA_CLICK records or
increase `interactions` rows; their independent acquisition usage counters are not
new registration or scan stages.

## Collection

`POST /events/cta` is public and throttled to 20 requests per 60 seconds under the
existing request-address policy. It accepts:

- `visitorId`: client UUID, with the same validation as visits;
- `path`: current allowlisted public path, max 200 characters;
- `source`: `direct`, `google`, `yandex`, `referral`, `campaign`, `dsgners`, `behance` or `dprofile` from the saved
  first-touch context;
- optional `landingPath`: the saved first-touch public path, with the same bounds;
- optional boolean `internal`;
- `cta`: one fixed value from the table below.

| CTA | Permitted current path |
| --- | --- |
| landing_register | `/` |
| landing_demo | `/` |
| guide_register | `/guides/<slug>` |
| guide_demo | `/guides/<slug>` |
| demo_register | `/demo` |

Invalid values in the defined fields are rejected: unknown CTA names, mismatched
placements, raw URLs, queries, fragments and email strings are not valid context.
The production ValidationPipe whitelists DTO properties and strips unknown fields
(such as client-supplied entityId, UTM, email, referrer or IP fields); those extra
properties are not themselves a 400 response and are never forwarded or stored.
No raw referrer, IP, user agent or arbitrary text field is added to the event.
The optional CTA internal flag preserves its raw submitted type: JSON true/false
are accepted, whereas strings such as "false"/"true" and numeric values are
rejected instead of undergoing the global pipe's implicit Boolean conversion.

The server constructs `ProductEvent.name = CTA_CLICK` and
`entityId = <path>#<cta>`, using only validated parts. It stores the existing
source/landing fields with `attributionKind = client-click` and dedupes with
`cta-v1:<visitorId>:<path>:<cta>`. Repeated requests for that combination do not
increase a click counter or replace the original event's source/time/landing.
The measure is unique recorded browser identifiers per placement/CTA, not total
clicks. The client already renews first-touch identifiers after 30 days; backend
dedupe remains bound to the identifier, not a calendar bucket.

CTA recording never creates a PAGE_VISIT or REGISTERED event, claims a visitor
for an account, or changes acquisition source/landing metadata. An explicit
`internal:true` request may only set existing events' isInternal flag for the UUID,
as the visit opt-out already does. Flags are sticky. Internal insert/mark failures
return HTTP 503 rather than falsely acknowledging persistence. Ordinary telemetry
failures remain best-effort and must not interrupt navigation or signup.

The fixed `dsgners`, `behance` and `dprofile` labels are accepted from the existing first-touch context, as
described in [ACQUISITION.md](ACQUISITION.md). It adds no CTA names or placements,
UTM fields, new attribution rule, historical reclassification or schema migration.
An existing first touch is not replaced when a later marked article link is used;
all source labels remain forgeable client measurements. CTA source context does
not itself establish a visit or make a registration enter the observed cohort.

## Read projection

The added response is:

```json
{
  "model": "unique-browser-cta",
  "trackingSince": "2026-12-08T12:00:00.000Z",
  "rows": [
    { "cta": "landing_register", "path": "/", "visitors": 1,
      "registered": 0, "firstScan": 0 }
  ]
}
```

`trackingSince` is the earliest valid recorded client-click event, including
internal diagnostics; it is not an invented deployment or marketing start date.
Rows use the existing rolling 30-day reporting window and only valid recorded
CTA_CLICK/client-click rows. The first event for each UUID/path/CTA is selected
before the time filter, so a duplicate cannot rejuvenate an aged-out click.

Known server QA email exclusions and all sticky internal visitor flags apply
before aggregation, including a concurrently inserted internal event for another
path or event type when that flag is visible in the consistent read snapshot. A click row itself need not carry true when another event
already excludes that visitor. Admin report execution remains read-only.

For each row:

- `visitors` counts distinct eligible UUIDs with a recorded click;
- `registered` counts those identifiers' first account registration only when
  both account creation and the server REGISTERED event are at or after the click;
- `firstScan` counts a first qualifying successful scan after that registration
  and click, of a project with an earlier PROJECT_ADDED event under the same
  account and project identifier. A different account/project, an unfinished
  import, failure or report view cannot supply this step. Scheduled successful
  scans can qualify; they do not prove a human return visit.

A client-declared registration may link to a genuine recorded CTA even when visit
transport was blocked. That does not turn it into observed acquisition: the
separate first-touch cohort can still show it as unattributed. Existing accounts
created before a click are not new post-click registrations. No historical events
or links are backfilled, and no payment or entitlement logic is changed.

The same identifier may click several placements before one registration, so the
rows overlap. Summing rows does not yield unique people, registrations or scans.
No last-click winner is selected. Client IDs and requests are forgeable; blocked
transport, lost navigation-time requests and missing server milestones can
underreport behavior. Ordering uses server event timestamps, not untrusted client
click timestamps. A recorded relationship is not proof that the CTA caused the
registration or successful scan. Deleted users and missing event history remain
unrecoverable from this projection.

## Verification

Unit tests exercise allowed DTOs/privacy boundaries, unique keys, sticky flags
and explicit-mark failure acknowledgement, temporal ordering, account/project
ownership, version gating, window aging, overlapping rows and read-only QA
filtering. No schema migration, real user, job, payment, email or production test
mutation is required for this release.
