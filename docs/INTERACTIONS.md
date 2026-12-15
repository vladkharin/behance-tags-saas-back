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
- `source`: `direct`, `google`, `yandex`, `referral`, `campaign`, `dsgners`, `dsgners-case-presentation`, `dsgners-uiux-query-selection`, `dsgners-coffee-tags`, `behance` or `dprofile` from the saved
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
| generator_register | `/behance-tag-generator` only |
| guide_tags_generator | `/guides/kak-pravilno-podbirat-tegi-na-behance` only |
| guide_tags_project_submit | `/guides/kak-pravilno-podbirat-tegi-na-behance` only |
| guide_stats_project_submit | `/guides/statistika-behance-i-pozicii-po-tegam` only |

The generator records registration intent. Generated tags and inputs stay on the
client. The original landing path may differ from the generator path.

The two project-submit IDs represent submission of a client-validated, normalized
Behance project link, not typing, a button click with invalid input, an anonymous
scan or a guaranteed project addition. The actual link is held only by the
existing pending-project handoff; it is not an analytics field. Registration,
email confirmation and explicit project addition still use their existing paths.
As with all public CTA events, forged requests cannot prove valid input or a person.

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
`public-v3:<trafficClass>:CTA_CLICK:client-click:<visitorId>:<path>#<cta>`. Repeated requests for that combination do not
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

The fixed `dsgners`, `dsgners-case-presentation`, `dsgners-uiux-query-selection`, `dsgners-coffee-tags`, `behance` and `dprofile` labels are accepted from the existing first-touch context, as
described in [ACQUISITION.md](ACQUISITION.md). The guide-submit extension adds only
the two fixed CTA/path pairs above, without UTM fields, a new attribution rule,
historical reclassification or a schema migration.
An existing first touch is not replaced when a later marked article link is used;
all source labels remain forgeable client measurements. CTA source context does
not itself establish a visit or make a registration enter the observed cohort.

## Read projection

The added response is:

```json
{
  "model": "unique-browser-cta",
  "milestoneModel": "verified-own-project-v1",
  "cohort": "first-cta-per-browser-path",
  "returnDefinition": "same-project-later-utc-day",
  "since": "2026-11-12T12:00:00.000Z",
  "until": "2026-12-12T12:00:00.000Z",
  "trackingSince": "2026-12-08T12:00:00.000Z",
  "rows": [
    { "cta": "landing_register", "path": "/", "visitors": 1,
      "registered": 0, "verified": 0, "projectAdded": 0, "firstScan": 0,
      "reportViewed": 0, "returnedToReport": 0, "paid": 0, "paidAfterFirstScan": 0,
      "visitToRegistrationPct": 0, "registrationToFirstScanPct": null,
      "firstScanToPaymentPct": null, "reportToReturnPct": null }
  ]
}
```

`trackingSince` is the earliest valid recorded client-click event, including
internal diagnostics; it is not an invented deployment or marketing start date.
Rows use the existing rolling 30-day reporting window and only valid recorded
CTA_CLICK/client-click rows. The first event for each UUID/path/CTA is selected
before the time filter, so a duplicate cannot rejuvenate an aged-out click.
`since`/`until` bound the click cohort and observation cutoff, respectively. All
downstream events must occur after registration and no later than `until`.
First-touch acquisition remains a separate cohort; its denominator is not used
for CTA rates. Source labels from different reports must not be added as people.

Known server QA email exclusions and all sticky internal visitor flags apply
before aggregation, including a concurrently inserted internal event for another
path or event type when that flag is visible in the consistent read snapshot. A click row itself need not carry true when another event
already excludes that visitor. Admin report execution remains read-only.

For each row:

- `visitors` counts distinct eligible UUIDs with a recorded click;
- `registered` counts those identifiers' first account registration only when
  both account creation and the server REGISTERED event are at or after the click;
- `verified` requires an EMAIL_VERIFIED event after registration;
- `projectAdded` requires PROJECT_ADDED after that verification;
- `firstScan` counts a first qualifying successful scan after those steps,
  of a project with an earlier PROJECT_ADDED event under the same
  account and project identifier. A different account/project, an unfinished
  import, failure or report view cannot supply this step. Scheduled successful
  scans can qualify; they do not prove a human return visit;
- `reportViewed` requires an authenticated client REPORT_VIEWED event after a
  qualifying successful scan of the same own project;
- `returnedToReport` requires another such client view of the same project on
  a later UTC calendar day. Same-day reloads, a different project's report and
  scheduled scans do not qualify. This is a later-day return, not 24-hour or D7
  retention, and does not infer a past return from missing events;
- `paid` counts a live `robokassa-live`/`lava` PAYMENT_COMPLETED after registration;
  payment may precede activation. `paidAfterFirstScan` additionally requires the
  payment to follow the qualifying first scan. Test/unknown payment sources do
  not count. All counts are per eligible browser's first registered account,
  not counts of scans, report views or orders.

`visitToRegistrationPct = registered / visitors`,
`registrationToFirstScanPct = firstScan / registered`,
`firstScanToPaymentPct = paidAfterFirstScan / firstScan` and
`reportToReturnPct = returnedToReport / reportViewed`, rounded to one decimal
percent. A zero denominator returns `null`, not an invented zero conversion.
The added `milestoneModel` makes explicit that firstScan now requires verification
before project addition; legacy rows without that recorded sequence stay incomplete.

`POST /events/report-viewed` retains JWT, current ownership and completed-report
checks. Its daily UTC dedupe key is
`report-view-v2:<userId>:<projectId>:<YYYY-MM-DD>`; repeated renders in the same
day do not increase counts and the next day can be measured. Historical lifetime
deduped REPORT_VIEWED rows remain unchanged and may supply the first genuine view.
This changes collection only for future views; no old returns are backfilled.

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

For future operator QA, enable the existing explicit analytics opt-out before
visiting public pages: `?beranked_qa=1` sets the browser's sticky
`beranked:analytics-excluded=1` marker. Known configured QA/admin registrations
are also excluded. The query flag is not an acquisition field or campaign.
The admin funnel's "Внутренние проверки этого браузера" section provides
"Исключить этот браузер" for the same opt-out. Re-enabling future visits creates
a new browser identifier; it does not undo exclusions on the old one.
Do not silently label unknown `direct` UUIDs as QA, delete them or retrospectively
guess their origin. An unmarked UUID is not proof of an external human visitor.

## Verification

Unit tests exercise allowed DTOs/privacy boundaries, unique keys, sticky flags
and explicit-mark failure acknowledgement, temporal ordering, account/project
ownership, ordered verification, live/test payment separation, later-UTC-day
report returns, source preservation, version gating, window aging, overlapping rows and read-only QA
filtering. No schema migration, real user, job, payment, email or production test
mutation is required for this release.
