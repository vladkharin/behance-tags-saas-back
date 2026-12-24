import { TAG_HELPER_PATH, tagHelperActionForEvent } from './tag-helper';

import { placements } from './placements';
export const ACQUISITION_SOURCES = [
  ...Object.keys(placements),
  'direct',
  'google',
  'yandex',
  'referral',
  'campaign',
  'dsgners',
  'dsgners-case-presentation',
  'dsgners-uiux-query-selection',
  'dsgners-coffee-tags',
  'dsgners-schedule',
  'dsgners-slot',
  'dprofile-slot',
  'behance-slot',
  'compare-telegram',
  'compare-course',
  'compare-article',
  'compare-share',
  'rank-behance',
  'rank-tg-01',
  'rank-tg-02',
  'rank-tg-03',
  'rank-tg-04',
  'rank-tg-05',
  'dsgners-lookbook',
  'dprofile-lookbook',
  'behance-lookbook',
  'cyrillicdesign-lookbook',
  'behance',
  'dprofile',
] as const;
export const PUBLIC_LANDING_PATTERN =
  /^\/(?:tags(?:\/[a-z0-9-]+)?|guides(?:\/[a-z0-9-]+)?|plans|help|demo|auth|behance-tag-generator|behance-title-generator|behance-description-generator|behance-cover-checker|behance-project-audit|behance-competitor-analysis)?$/;
export type AttributionKind =
  | 'observed-visit'
  | 'client-declared'
  | 'unknown'
  | 'client-click'
  | 'client-utility';
export const cleanLanding = (value: unknown): string | null =>
  typeof value === 'string' &&
  value.length <= 200 &&
  PUBLIC_LANDING_PATTERN.test(value)
    ? value
    : null;
export const validSource = (value: unknown): value is string =>
  typeof value === 'string' &&
  (ACQUISITION_SOURCES as readonly string[]).includes(value);
export const cleanVisitor = (value: unknown): string | null =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  )
    ? value.toLowerCase()
    : null;

export interface AcquisitionEvent {
  id?: string;
  name: string;
  createdAt: Date;
  source?: string;
  entityId?: string | null;
  visitorId?: string | null;
  landingPath?: string | null;
  attributionKind?: string | null;
  isInternal?: boolean;
  trafficClass?: string | null;
}
export interface AcquisitionUser {
  id: string;
  createdAt: Date;
  productEvents: AcquisitionEvent[];
}
export interface AcquisitionMetrics {
  visitors: number;
  tagHelperPrepared: number;
  tagHelperCopied: number;
  registered: number;
  emailVerified: number;
  projectAdded: number;
  firstScan: number;
  paidAfterFirstScan: number;
  paidUsers: number;
  visitToRegistrationPct: number | null;
  registrationToFirstScanPct: number | null;
  firstScanToPaymentPct: number | null;
}
const emptyMetrics = (): AcquisitionMetrics => ({
  visitors: 0,
  tagHelperPrepared: 0,
  tagHelperCopied: 0,
  registered: 0,
  emailVerified: 0,
  projectAdded: 0,
  firstScan: 0,
  paidAfterFirstScan: 0,
  paidUsers: 0,
  visitToRegistrationPct: null,
  registrationToFirstScanPct: null,
  firstScanToPaymentPct: null,
});
const pct = (n: number, total: number) =>
  total ? Math.round((n / total) * 1000) / 10 : null;
function rates(value: AcquisitionMetrics) {
  value.visitToRegistrationPct = pct(value.registered, value.visitors);
  value.registrationToFirstScanPct = pct(value.firstScan, value.registered);
  value.firstScanToPaymentPct = pct(value.paidAfterFirstScan, value.firstScan);
}
export function summarizeAcquisition(
  pages: AcquisitionEvent[],
  users: AcquisitionUser[],
  internalVisitors: Set<string>,
  since: Date,
  now: Date,
  utilityEvents: AcquisitionEvent[] = [],
) {
  // A concurrent internal utility mark excludes the UUID, even if an earlier
  // page observation itself was inserted before that flag became visible.
  const excludedVisitors = new Set(internalVisitors);
  for (const event of [...pages, ...utilityEvents]) {
    const id = cleanVisitor(event.visitorId);
    if (id && event.isInternal) excludedVisitors.add(id);
  }
  // Find the first filtered observation before applying the reporting window.
  const first = new Map<string, AcquisitionEvent>();
  for (const page of [...pages].sort(
    (a, b) =>
      a.createdAt.getTime() - b.createdAt.getTime() ||
      (a.id || '').localeCompare(b.id || ''),
  )) {
    const id = cleanVisitor(page.visitorId);
    if (
      page.name !== 'PAGE_VISIT' ||
      page.attributionKind !== 'observed-visit' ||
      !id ||
      !cleanLanding(page.landingPath) ||
      !validSource(page.source) ||
      page.createdAt > now
    )
      continue;
    if (!first.has(id)) first.set(id, page);
  }
  const cohort = [...first].filter(([, page]) => page.createdAt >= since);
  const groups = new Map<
    string,
    AcquisitionMetrics & { source: string; landingPath: string }
  >();
  const groupFor = (page: AcquisitionEvent) => {
    const key = JSON.stringify([page.source, page.landingPath]);
    let group = groups.get(key);
    if (!group) {
      group = {
        ...emptyMetrics(),
        source: page.source!,
        landingPath: page.landingPath!,
      };
      groups.set(key, group);
    }
    return group;
  };
  for (const [id, page] of cohort)
    if (!excludedVisitors.has(id)) groupFor(page).visitors++;
  const firstUtility = new Set<string>();
  for (const event of [...utilityEvents].sort(
    (a, b) =>
      a.createdAt.getTime() - b.createdAt.getTime() ||
      (a.id || '').localeCompare(b.id || ''),
  )) {
    const id = cleanVisitor(event.visitorId);
    const action = tagHelperActionForEvent(event.name);
    if (
      !id ||
      !action ||
      event.attributionKind !== 'client-utility' ||
      event.entityId !== TAG_HELPER_PATH ||
      !validSource(event.source) ||
      (event.landingPath != null && !cleanLanding(event.landingPath)) ||
      event.createdAt > now
    )
      continue;
    const key = `${id}:${action}`;
    if (firstUtility.has(key)) continue;
    firstUtility.add(key);
    const page = first.get(id);
    if (
      !page ||
      page.createdAt < since ||
      event.createdAt < page.createdAt ||
      excludedVisitors.has(id)
    )
      continue;
    // The original PAGE_VISIT owns the source/landing group, not this request.
    groupFor(page)[
      action === 'prepare' ? 'tagHelperPrepared' : 'tagHelperCopied'
    ]++;
  }
  const claims = new Set<string>();
  let unattributedRegistrations = 0,
    attributedRegistrationsOutsideCohort = 0;
  const registrations = users
    .map((user) => ({
      user,
      registration: [...user.productEvents]
        .filter((e) => e.name === 'REGISTERED')
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0],
    }))
    .sort(
      (a, b) =>
        (a.registration?.createdAt.getTime() ?? a.user.createdAt.getTime()) -
          (b.registration?.createdAt.getTime() ?? b.user.createdAt.getTime()) ||
        a.user.id.localeCompare(b.user.id),
    );
  for (const { user, registration } of registrations) {
    const id = cleanVisitor(registration?.visitorId),
      page = id ? first.get(id) : undefined;
    const alreadyClaimed = !!id && claims.has(id);
    if (id) claims.add(id);
    if (user.createdAt < since || user.createdAt > now) continue;
    const valid =
      id &&
      page &&
      registration?.attributionKind === 'observed-visit' &&
      !excludedVisitors.has(id) &&
      !alreadyClaimed &&
      page.createdAt <= user.createdAt &&
      user.createdAt.getTime() - page.createdAt.getTime() <= 30 * 86400000 &&
      registration.createdAt >= user.createdAt &&
      registration.source === page.source &&
      registration.landingPath === page.landingPath;
    if (!valid) {
      unattributedRegistrations++;
      continue;
    }
    if (page.createdAt < since) {
      attributedRegistrationsOutsideCohort++;
      continue;
    }
    const group = groupFor(page);
    group.registered++;
    const events = user.productEvents.filter(
      (e) => e.createdAt >= registration.createdAt && e.createdAt <= now,
    );
    const verified = events
      .filter((e) => e.name === 'EMAIL_VERIFIED')
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
    const added = verified
      ? events
          .filter(
            (e) =>
              e.name === 'PROJECT_ADDED' &&
              e.entityId &&
              e.createdAt >= verified.createdAt,
          )
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      : [];
    // Any project may be the first successful one, but its own add must precede its scan.
    const scan = added.length
      ? events
          .filter(
            (e) =>
              e.name === 'SCAN_COMPLETED' &&
              e.entityId &&
              added.some(
                (project) =>
                  project.entityId === e.entityId &&
                  project.createdAt <= e.createdAt,
              ),
          )
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0]
      : undefined;
    const paid = events.filter(
      (e) =>
        e.name === 'PAYMENT_COMPLETED' &&
        ['robokassa-live', 'lava'].includes(e.source || ''),
    );
    if (verified) group.emailVerified++;
    if (added.length) group.projectAdded++;
    if (scan) group.firstScan++;
    if (paid.length) group.paidUsers++;
    if (scan && paid.some((e) => e.createdAt >= scan.createdAt))
      group.paidAfterFirstScan++;
  }
  const totals = emptyMetrics();
  const countKeys = [
    'visitors',
    'tagHelperPrepared',
    'tagHelperCopied',
    'registered',
    'emailVerified',
    'projectAdded',
    'firstScan',
    'paidAfterFirstScan',
    'paidUsers',
  ] as const;
  for (const group of groups.values()) {
    for (const key of countKeys) totals[key] += group[key];
    rates(group);
  }
  rates(totals);
  return {
    model: 'first-touch-30d' as const,
    since,
    trackingSince:
      [...first].find(([id]) => !excludedVisitors.has(id))?.[1].createdAt ??
      null,
    groups: [...groups.values()].sort(
      (a, b) =>
        b.visitors - a.visitors ||
        a.source.localeCompare(b.source) ||
        a.landingPath.localeCompare(b.landingPath),
    ),
    totals,
    unattributedRegistrations,
    attributedRegistrationsOutsideCohort,
    internalExcludedVisitors: cohort.filter(([id]) => excludedVisitors.has(id))
      .length,
  };
}
