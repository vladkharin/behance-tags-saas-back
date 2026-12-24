import {
  cleanLanding,
  cleanVisitor,
  validSource,
  type AcquisitionEvent,
  type AcquisitionUser,
} from './acquisition';

import { isCaseToolPath } from './case-tool';

export const CTA_IDS = [
  'workshop_example',
  'workshop_pricing',
  'landing_register',
  'landing_project_submit',
  'landing_demo',
  'landing_compare',
  'landing_list_saved',
  'landing_list_plans',
  'guide_register',
  'guide_demo',
  'demo_register',
  'generator_register',
  'guide_tags_generator',
  'demo_project_submit',
  'guide_tags_project_submit',
  'guide_stats_project_submit',
] as const;
export type CtaId = (typeof CTA_IDS)[number];
export const GUIDE_PROJECT_SUBMIT_PATHS = {
  guide_tags_project_submit: '/guides/kak-pravilno-podbirat-tegi-na-behance',
  guide_stats_project_submit: '/guides/statistika-behance-i-pozicii-po-tegam',
} as const;
export const isCtaId = (value: unknown): value is CtaId =>
  typeof value === 'string' && (CTA_IDS as readonly string[]).includes(value);
export function validCtaPlacement(path: unknown, cta: unknown): path is string {
  const cleanPath = cleanLanding(path);
  if (!cleanPath || !isCtaId(cta)) return false;
  if (cta === 'workshop_example' || cta === 'workshop_pricing')
    return isCaseToolPath(path);
  if (cta === 'generator_register')
    return cleanPath === '/behance-tag-generator';
  if (cta === 'guide_tags_generator')
    return cleanPath === GUIDE_PROJECT_SUBMIT_PATHS.guide_tags_project_submit;
  if (cta in GUIDE_PROJECT_SUBMIT_PATHS)
    return (
      cleanPath ===
      GUIDE_PROJECT_SUBMIT_PATHS[cta as keyof typeof GUIDE_PROJECT_SUBMIT_PATHS]
    );
  if (cta.startsWith('landing_')) return cleanPath === '/';
  if (cta.startsWith('guide_')) return /^\/guides\/[a-z0-9-]+$/.test(cleanPath);
  return (
    (cta === 'demo_register' || cta === 'demo_project_submit') &&
    cleanPath === '/demo'
  );
}
export function parseCtaEntity(
  value: unknown,
): { path: string; cta: CtaId } | null {
  if (typeof value !== 'string') return null;
  const pieces = value.split('#');
  if (
    pieces.length !== 2 ||
    !validCtaPlacement(pieces[0], pieces[1]) ||
    !isCtaId(pieces[1])
  )
    return null;
  return { path: pieces[0], cta: pieces[1] };
}
export interface InteractionRow {
  cta: CtaId;
  path: string;
  visitors: number;
  registered: number;
  verified: number;
  projectAdded: number;
  firstScan: number;
  reportViewed: number;
  returnedToReport: number;
  paid: number;
  paidAfterFirstScan: number;
  visitToRegistrationPct: number | null;
  registrationToFirstScanPct: number | null;
  firstScanToPaymentPct: number | null;
  reportToReturnPct: number | null;
}
const pct = (count: number, denominator: number) =>
  denominator ? Math.round((count / denominator) * 1000) / 10 : null;

export function summarizeInteractions(
  events: AcquisitionEvent[],
  users: AcquisitionUser[],
  internalVisitors: Set<string>,
  since: Date,
  now: Date,
) {
  const excluded = new Set(internalVisitors);
  for (const event of events) {
    const id = cleanVisitor(event.visitorId);
    if (id && event.isInternal) excluded.add(id);
  }
  const firstClicks = new Map<
    string,
    {
      event: AcquisitionEvent;
      visitorId: string;
      entity: { path: string; cta: CtaId };
    }
  >();
  for (const event of [...events].sort(
    (a, b) =>
      a.createdAt.getTime() - b.createdAt.getTime() ||
      (a.id || '').localeCompare(b.id || ''),
  )) {
    const visitorId = cleanVisitor(event.visitorId),
      entity = parseCtaEntity(event.entityId);
    if (
      event.name !== 'CTA_CLICK' ||
      event.attributionKind !== 'client-click' ||
      !visitorId ||
      !entity ||
      !validSource(event.source) ||
      event.createdAt > now ||
      (event.landingPath != null && !cleanLanding(event.landingPath))
    )
      continue;
    const key = JSON.stringify([visitorId, entity.path, entity.cta]);
    if (!firstClicks.has(key))
      firstClicks.set(key, { event, visitorId, entity });
  }
  const registrations = users
    .flatMap((user) =>
      user.productEvents
        .filter(
          (event) =>
            event.name === 'REGISTERED' &&
            event.createdAt >= user.createdAt &&
            event.createdAt <= now,
        )
        .map((event) => ({ user, event })),
    )
    .sort(
      (a, b) =>
        a.event.createdAt.getTime() - b.event.createdAt.getTime() ||
        a.user.id.localeCompare(b.user.id),
    );
  const firstAccounts = new Map<string, (typeof registrations)[number]>();
  for (const record of registrations) {
    const id = cleanVisitor(record.event.visitorId);
    if (id && record.event.isInternal) excluded.add(id);
    if (id && !firstAccounts.has(id)) firstAccounts.set(id, record);
  }
  const rows = new Map<string, InteractionRow>();
  for (const { event: click, visitorId, entity } of firstClicks.values()) {
    if (click.createdAt < since || excluded.has(visitorId)) continue;
    const key = JSON.stringify([entity.path, entity.cta]);
    if (!rows.has(key))
      rows.set(key, {
        ...entity,
        visitors: 0,
        registered: 0,
        verified: 0,
        projectAdded: 0,
        firstScan: 0,
        reportViewed: 0,
        returnedToReport: 0,
        paid: 0,
        paidAfterFirstScan: 0,
        visitToRegistrationPct: null,
        registrationToFirstScanPct: null,
        firstScanToPaymentPct: null,
        reportToReturnPct: null,
      });
    const row = rows.get(key)!;
    row.visitors++;
    const registration = firstAccounts.get(visitorId);
    if (
      !registration ||
      registration.user.createdAt < click.createdAt ||
      registration.event.createdAt < click.createdAt
    )
      continue;
    row.registered++;
    const after = registration.event.createdAt;
    const milestones = registration.user.productEvents
      .filter((event) => event.createdAt >= after && event.createdAt <= now)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const verified = milestones.find(
      (event) => event.name === 'EMAIL_VERIFIED',
    );
    // The server's project-added and scan events must belong to this same account
    // and entity. A scan from another project/account cannot activate the click.
    const added = milestones.filter(
      (event) =>
        verified &&
        event.name === 'PROJECT_ADDED' &&
        event.entityId &&
        event.createdAt >= verified.createdAt,
    );
    const successful = milestones.filter(
      (event) =>
        event.name === 'SCAN_COMPLETED' &&
        event.entityId &&
        added.some(
          (project) =>
            project.entityId === event.entityId &&
            project.createdAt <= event.createdAt,
        ),
    );
    const scan = successful[0];
    const views = milestones.filter(
      (event) =>
        event.name === 'REPORT_VIEWED' &&
        event.source === 'client' &&
        event.entityId &&
        successful.some(
          (success) =>
            success.entityId === event.entityId &&
            success.createdAt <= event.createdAt,
        ),
    );
    // A scheduled scan is product activity, not a human return. Require an
    // explicit view of the same completed report on a later calendar day UTC.
    const returned = views.some((view, index) =>
      views
        .slice(0, index)
        .some(
          (earlier) =>
            earlier.entityId === view.entityId &&
            earlier.createdAt.toISOString().slice(0, 10) <
              view.createdAt.toISOString().slice(0, 10),
        ),
    );
    const payments = milestones.filter(
      (event) =>
        event.name === 'PAYMENT_COMPLETED' &&
        ['robokassa-live', 'lava'].includes(event.source || ''),
    );
    if (verified) row.verified++;
    if (added.length) row.projectAdded++;
    if (scan) row.firstScan++;
    if (views.length) row.reportViewed++;
    if (returned) row.returnedToReport++;
    if (payments.length) row.paid++;
    if (scan && payments.some((payment) => payment.createdAt >= scan.createdAt))
      row.paidAfterFirstScan++;
  }
  for (const row of rows.values()) {
    row.visitToRegistrationPct = pct(row.registered, row.visitors);
    row.registrationToFirstScanPct = pct(row.firstScan, row.registered);
    row.firstScanToPaymentPct = pct(row.paidAfterFirstScan, row.firstScan);
    row.reportToReturnPct = pct(row.returnedToReport, row.reportViewed);
  }
  return {
    model: 'unique-browser-cta' as const,
    milestoneModel: 'verified-own-project-v1' as const,
    cohort: 'first-cta-per-browser-path' as const,
    returnDefinition: 'same-project-later-utc-day' as const,
    since,
    until: now,
    trackingSince:
      [...firstClicks.values()].find(
        ({ visitorId }) => !excluded.has(visitorId),
      )?.event.createdAt ?? null,
    rows: [...rows.values()].sort(
      (a, b) =>
        b.visitors - a.visitors ||
        a.path.localeCompare(b.path) ||
        a.cta.localeCompare(b.cta),
    ),
  };
}
