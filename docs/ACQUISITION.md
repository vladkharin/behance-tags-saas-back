# First-touch acquisition measurement

The new report links an observed public browser identifier to one new registration,
then reads server milestones through that account's `userId`. It does not identify
unique people, establish that a search engine sent a real human, or provide
accounting revenue. Client-side source labels remain untrusted measurements.

## Collection contract

`POST /events/visit` accepts existing `visitorId` (UUID), `path`, and `source`, plus
optional `landingPath` and boolean `internal`. Supported source labels are
`direct`, `google`, `yandex`, `referral`, `campaign`, `dsgners`, `dsgners-case-presentation`, `dsgners-uiux-query-selection`, `dsgners-coffee-tags`, `behance`, `dprofile`, `dsgners-lookbook`, `dprofile-lookbook`, `behance-lookbook` and `cyrillicdesign-lookbook`. Paths are bounded to 200
characters and the public `/`, `/tags[/slug]`, `/guides[/slug]`, `/plans`, `/help`,
`/behance-tag-generator`, `/behance-title-generator`, `/behance-description-generator`,
`/behance-cover-checker`, `/behance-project-audit`, `/behance-competitor-analysis`,
`/demo` and `/auth` routes.
Full URLs, queries, fragments and email characters are
rejected. No referrer URLs, UTM values, IPs, user agents, emails, passwords or OTPs
are stored in ProductEvent metadata.

Only new packets supplying a valid `landingPath` produce `attributionKind:
observed-visit`. See the public event keys below. Packets without a landing retain NULL attribution metadata.
Existing keys are preserved, and
existing rows are not relabelled, assigned invented landings, or backfilled.
Multiple pageviews do not increase the visitor denominator.

Registration keeps existing optional `visitorId` and `acquisitionSource`, adding
optional `acquisitionLandingPath` and boolean `analyticsInternal`. After account
creation, telemetry records REGISTERED before sending the verification message.
Within a PostgreSQL transaction, an advisory lock on the visitor UUID serializes
registration claims. The first recorded registration may claim that identifier;
a following account still gets its own REGISTERED event, with NULL visitor,
unknown source/attribution, and no fabricated linkage. Retrying an existing signup
never changes its source or landing. This lock is measurement coordination only;
it is never consulted for authentication, ownership, tariff credit or payments.

The earliest new observed PAGE_VISIT before the account's creation supplies the
registration's fixed source and landing. It must be at most 30 days older than
signup. The earliest observation is located before applying the reporting window;
a later pageview cannot rejuvenate an expired first touch. If transport was
blocked or arrived after signup, valid client declarations may be retained as
`client-declared`. They do not manufacture a PAGE_VISIT or enter the observed
visitor cohort. Missing context is `unknown`. A telemetry failure does not block
registration or verification.

### Fixed article source: dsgners

The frontend classifies the existing exact article markers as `dsgners`: the
combination `utm_source=dsgners&utm_medium=article` with one of the campaigns
`behance-stats-20261210`, `behance-search-diary-20261212` or
`behance-control-search-20261213`. Each key must occur exactly once. These existing
publications keep their shared category and existing first-touch context. The backend accepts
that fixed source label for visits, optional registration context and CTA events.
The frontend sends only the label; unknown UTM fields submitted by another client
are stripped by the validation whitelist and are not forwarded or stored. Other
campaign markings continue to use `campaign` under the frontend classifier. Source labels are
untrusted client declarations, not proof of a real visit from the publication.

This additional category does not change the 30-day model, overwrite an earlier
source/landing, or reclassify historical `campaign`/`referral` observations.
Registration still prefers the earliest eligible observed visit over client
fallback; missing visit transport stays client-declared and unattributed in the
observed cohort. QA exclusion, server milestone ordering and qualifying live
payment confirmation rules apply identically. No schema migration or backfill is
needed. Older clients may keep sending existing categories or omit signup context.
Deploy backend support before the frontend starts sending the new category.

### Separate posting-pilot article sources

Three article campaigns have their own source labels.

| Fixed source label | Exact campaign (with `utm_source=dsgners&utm_medium=article`) |
| --- | --- |
| `dsgners-case-presentation` | `beranked-case-presentation-202612` |
| `dsgners-uiux-query-selection` | `beranked-uiux-query-selection-202612` |
| `dsgners-coffee-tags` | `beranked-coffee-tags-202612` |

All three keys must occur once with exact, case-sensitive values. Partial,
duplicated, prefixed, suffixed and other campaign markings remain `campaign`. The
backend accepts only these fixed labels through the existing visit, registration,
CTA and tag-helper contracts; it does not store raw UTM values or publication URLs.
These rows distinguish measured first-touch browser cohorts, not publication
views, unique people, verified referrals or accounting revenue. A copied marker
can produce the same label. The three older Dsgners campaigns remain `dsgners`.

An existing first touch is still authoritative for 30 days; later pilot links do
not replace it. Internal/sticky exclusions, observed-vs-declared attribution and
server milestone/payment rules apply unchanged. No migration, retrospective
reclassification, backfill, account exclusion or campaign baseline is added.
Deploy backend support before the frontend; support alone does not mean either
article is published or that any external traffic has occurred.

### Fixed portfolio source: behance

The single planned BeRanked UI/UX case uses the exact unique marker combination
`utm_source=behance&utm_medium=portfolio&utm_campaign=beranked-uiux-20261210`.
Only that combination is classified as `behance` by the frontend; each key must
occur once. Partial, duplicated or other campaign markings remain `campaign`.
This category does not label all Behance referral traffic or prove that a visitor
actually came from Behance. The backend accepts only the fixed label for existing
visit, registration, CTA and helper contexts; raw UTM values are not persisted.

The original eligible first touch remains authoritative for 30 days. A later
portfolio click does not overwrite an existing source/landing; no historical
`referral`/`campaign` rows are reclassified. QA exclusions, client-declared fallback,
utility/CTA separation and server milestone/payment rules stay unchanged. No
migration or backfill is required; deploy backend support before the frontend.

### Fixed portfolio source: dprofile

The adapted BeRanked case on Dprofile uses only
`utm_source=dprofile&utm_medium=portfolio&utm_campaign=beranked-uiux-20261211`,
with each key occurring exactly once. The frontend emits the fixed `dprofile`
category; partial, repeated or other markings stay `campaign`, and an unmarked
Dprofile referrer remains `referral`. Extra query/referrer values are not stored.
The marker can be copied elsewhere, so it is not proof of a Dprofile referral.

The backend accepts `dprofile` through the same bounded visit, registration,
CTA and tag-helper contracts. Existing first touch remains immutable for 30 days;
no historical traffic is reclassified. QA/sticky internal exclusion, first-signup
claims, utility/CTA separation and server-qualified scan/live-payment milestones
remain unchanged. No migration or backfill is needed. Deploy backend support
before frontend and placing the marked link; support alone does not establish
that a case has been published, any visits occurred or any payment was made.

## Traffic filtering and picker analytics

The maintenance runner adds the nullable ProductEvent field `trafficClass` in
`20261215000000_event_traffic_class`. Deploy the API first. Rollback can leave
the column in place. No backfill is required or reliable for past User-Agents.

All public event endpoints classify the request header on the server.
They store only `browser`, `bot`, `probe` or `unknown`. The unique key is
`public-v3:<trafficClass>:<name>:<attributionKind or legacy>:<visitorId>:<entityId>`.
A bot cannot consume the browser key. Only explicit internal marks are sticky.
Use `?beranked_qa=1` on the **first** page of manual tests in each browser
profile. Mark scripted requests with `User-Agent: BeRanked-QA/1.0`.
Classification is a heuristic. Scripts can imitate browsers.

Use the protected `GET /admin/funnel` for current reporting. Summing
`trafficQuality` returns the number of saved PAGE_VISIT observations in 30 days.
Internal markers take priority, followed by legacy (NULL), bot, probe, unknown
and browser. Only browser observations after internal exclusions enter traffic,
acquisition, CTA and utility reports. Missing or excluded visits cannot establish
observed signup attribution. Independent server account milestones remain
available under the existing account exclusions.

`POST /events/tag-generator` accepts the visit fields on
`/behance-tag-generator` and one action. Each maps to a separate client-utility
event with that fixed path. Tags, niches, clipboard payloads and CSV content
stay in the browser.

| Action | Event | Trigger |
| --- | --- | --- |
| edit | TAG_GENERATOR_EDITED | Category, project type or list changed by the visitor |
| copy | TAG_GENERATOR_COPIED | Browser reported copy success |
| csv | TAG_GENERATOR_CSV_STARTED | Browser download triggered, final save unknown |

`tagGenerator.totals` and `groups` count distinct browser IDs with an observed
picker visit in the window, grouped by the visit's first-touch category. Each
action is independent and counted once after the visit. `registerClicks` uses
the existing `generator_register` CTA. `registered` requires a subsequent
server registration attributed to that same browser, regardless of signup route.

`tagGenerator.guideSearch` splits Google and Yandex landings on the tag guide.
The denominator requires an observed guide visit with the guide as landing.
`clicked` requires the exact `guide_tags_generator` shortcut. `opened` requires
both this click and an observed picker visit after the guide. The two requests
can arrive in either order. The share is opened / visitors, undefined at zero.
These are associations within a browser, with no causal guarantee.

## Behance case tools

`POST /events/case-tool?mode=custom` records work on a visitor's project.
Use `?mode=example` for a sample. Exactly one of these modes is required.
The body contains the visit fields and one fixed action. The service stores
the tool's public route and mode as `entityId = path#mode`. Project fields,
generated text, tags, file names and clipboard contents stay in the browser.
Cover and audit telemetry excludes image data, dimensions, crop coordinates,
file metadata, project answers, analysis results, recommendations and report
text. Use the same fixed fields for all tools. The server validates each
action against the supplied route. For project comparisons, keep the same
allowlist for personal and sample results. Never send titles, project URLs,
publication dates, counters or other comparison inputs as event parameters.
Opening monitoring from the comparison page has no dedicated CTA event.

| Action | Accepted on | Report field | What the client observed |
| --- | --- | --- | --- |
| `generate` | Titles and descriptions | `generated` | A result was produced |
| `copy` | All case tools | `copied` | The browser confirmed copying a title, description or text report |
| `save` | Titles and descriptions | `saved` | A browser draft was saved |
| `to_tags` | Titles and descriptions | `toTags` | A visitor chose to transfer the result to the tag picker |
| `to_description` | `/behance-title-generator` | `toDescription` | A visitor chose to transfer a title to the description tool |
| `download` | `/behance-description-generator` | `downloadStarted` | A TXT download started |
| `check` | `/behance-cover-checker` | `checked` | Initial analysis finished and results are ready |
| `recheck` | `/behance-cover-checker` | `rechecked` | Another analysis finished |
| `download` | `/behance-cover-checker` | `downloadStarted` | A PNG download started |
| `check` | `/behance-project-audit` | `checked` | The first audit report is ready |
| `recheck` | `/behance-project-audit` | `rechecked` | A repeat audit finished |
| `download` | `/behance-project-audit` | `downloadStarted` | A report download started |
| `check` | `/behance-competitor-analysis` | `checked` | The first comparison is ready |
| `recheck` | `/behance-competitor-analysis` | `rechecked` | A new comparison finished |
| `download` | `/behance-competitor-analysis` | `downloadStarted` | A comparison report download started |

Both transfers record a choice on the originating page. A destination visit
requires its own `PAGE_VISIT`. Checking a cover does not count as a project
audit, even if the visitor also opens the audit page. The client cannot
verify a final file save.

In `GET /admin/funnel`, each `caseTools` entry contains a `path`, distinct
`visitors` to that page and two `modes` rows. Each row has a `mode`, the
applicable action counts and `activeVisitors` for browsers with at least one
such action. Each count deduplicates browser IDs independently. A browser
can appear in both modes and in multiple tools. Adding their counts overstates
unique reach. An action requires an observed browser visit to that exact
tool in the last 30 days, timestamped at or before the action. The shared
traffic and QA filters apply. Deploy the API first. No migration is needed.

## Internal and QA exclusion

The backend excludes the existing default owner, owner aliases, ADMIN_EMAILS and
ANALYTICS_EXCLUDED_EMAILS. Configure the latter privately with confirmed QA
accounts before rollout; do not infer QA solely from disposable domains or paid
plan names, and do not commit personal address lists to this repository.
A browser may explicitly opt out with `internal:true`. That flag marks all
existing events for its UUID and is sticky: sending false cannot reactivate it.
An explicit mark returns HTTP 503 if persistence cannot be confirmed; ordinary
visit telemetry remains best-effort. The frontend can display a failed
acknowledgement and retry. Signing up with a known internal email also marks the
linked visitor. Reports additionally apply the current server email policy, so
those linked anonymous visitors are excluded from denominators as well as stages.
Opting back in requires a fresh UUID on the client. A UUID is a public client
measurement identifier, never a security credential.

## Report contract

`GET /admin/funnel` remains authenticated/admin-only and retains `since`,
`trackingSince`, `traffic`, `stages`, and `paidUsers` for compatible clients.
The traffic breakdown now includes only classified browser visits after QA exclusions.
`traffic.sessions` counts distinct client identifiers per source. The compatible paid counter excludes
explicit `robokassa-test` events but can still contain unclassified historical
payment events. It must not be presented as verified live revenue.

The added `acquisition` object has model `first-touch-30d`, a rolling 30-day
first-observed-visit cohort, and a distinct `trackingSince` for the first new
observed PAGE_VISIT. Legacy observations do not establish this date. Groups are
partitioned by the initial source and landing, with totals recomputed from counts:

| Field | Meaning |
| --- | --- |
| visitors | Distinct eligible client UUIDs whose first new observation is in the window, after exclusions |
| tagHelperPrepared | Eligible visitor UUIDs with a first recorded prepare action after their observed first visit |
| tagHelperCopied | Eligible visitor UUIDs with a first recorded copy action after their observed first visit |
| registered | First eligible registration linked to each visitor, after its observation |
| emailVerified | Recorded server verification after registration |
| projectAdded | Recorded project creation after verification |
| firstScan | First recorded successful scan of a qualifying added project, including scheduled scans |
| paidUsers | At least one provider-confirmed qualifying payment after registration, independent of activation |
| paidAfterFirstScan | A qualifying payment confirmation event at or after the first successful scan |
| visitToRegistrationPct | registered / visitors |
| registrationToFirstScanPct | firstScan / registered |
| firstScanToPaymentPct | paidAfterFirstScan / firstScan |

Repeated projects, scans and payments do not count an account twice. A failed
first project does not prevent a later project becoming the first successful
one. A scan cannot borrow another project's add event. `source:user` means the
request's account context, not a proved external human. A scheduled scan is a
technical success, not a visit or report view.

The additive helper counters are independent usage measurements, not registration
stages or inputs to conversion rates. Their endpoint, fixed metadata, dedupe,
temporal limits and no-visit behavior are described in [TAG_HELPER.md](TAG_HELPER.md).
Utility use does not create CTA events, alter first-touch source/landing or
require a new schema/migration.

Payment confirmations are tagged in the existing settlement transaction:
`robokassa-live`, `robokassa-test`, or `lava`. New acquisition paid metrics accept
only `robokassa-live`/`lava`; explicit test and unknown/legacy sources are omitted.
No new sandbox property is invented for Lava. These timestamps describe server
PAYMENT_COMPLETED/callback recording, not when the bank accepted money or when an
order was created. For example, a payment confirmed before the scan appears in
paidUsers but not paidAfterFirstScan. Old payment source tags are not rewritten.

Ratios with zero denominators are NULL. One UUID cannot convert two accounts, so
account-to-visitor conversion cannot exceed 100% in this model. All metrics are
recorded-event stages, not reconstructed historical behavior. `unattributedRegistrations`
counts noninternal accounts created in the registration window without a valid
observed linkage, including legacy missing REGISTERED records and client-declared
fallback. `attributedRegistrationsOutsideCohort` separately counts registrations
whose genuine first observation has aged outside the visit window; they are not
renamed direct or silently represented as unknown. `internalExcludedUsers` counts
excluded accounts created in the registration window; `internalExcludedVisitors`
counts excluded new first-observed identifiers in the visit window. The optional
`legacyVisitEventsInWindow` exposes the volume of unversioned page observations.

## Rollout and migration

Deploy the backend first, then the frontend that sends new optional DTO fields.
The additive migration `20261208000000_acquisition_attribution` adds nullable
landingPath/attributionKind, default-false isInternal, and the visitor/name/time
index. It contains no attribution UPDATE/backfill. The existing maintenance
runner includes it for legacy installations; fresh Prisma installations use the
normal migration ledger. Never modify a migration already recorded by either
ledger. Repeated maintenance execution is idempotent and checksum-checked.
The default false flag means not marked internal, not proven external.

Before rollout, test in isolated PostgreSQL: fresh migrations/schema parity,
legacy additive repair and unchanged existing events, repeated maintenance,
checksum rejection/rollback, concurrent visitor claims, internal exclusion and
blocked-visit fallback. Unit tests cover temporal cohorts, legacy separation,
unknown/test payments, percentages, privacy validation and failure handling.
Production diagnosis can remain read-only; do not create real customers, orders,
scans, emails or fiscal registrations merely to validate analytics.
