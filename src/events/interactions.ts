import {
  cleanLanding,
  cleanVisitor,
  validSource,
  type AcquisitionEvent,
  type AcquisitionUser,
} from './acquisition';

export const CTA_IDS = [
  'landing_register',
  'landing_demo',
  'guide_register',
  'guide_demo',
  'demo_register',
] as const;
export type CtaId = (typeof CTA_IDS)[number];
export const isCtaId = (value: unknown): value is CtaId =>
  typeof value === 'string' && (CTA_IDS as readonly string[]).includes(value);
export function validCtaPlacement(path: unknown, cta: unknown): path is string {
  const cleanPath = cleanLanding(path);
  if (!cleanPath || !isCtaId(cta)) return false;
  if (cta.startsWith('landing_')) return cleanPath === '/';
  if (cta.startsWith('guide_')) return /^\/guides\/[a-z0-9-]+$/.test(cleanPath);
  return cta === 'demo_register' && cleanPath === '/demo';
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
  firstScan: number;
}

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
      rows.set(key, { ...entity, visitors: 0, registered: 0, firstScan: 0 });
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
    // The server's project-added and scan events must belong to this same account
    // and entity. A scan from another project/account cannot activate the click.
    const added = registration.user.productEvents.filter(
      (event) =>
        event.name === 'PROJECT_ADDED' &&
        event.entityId &&
        event.createdAt >= after &&
        event.createdAt <= now,
    );
    const successful = registration.user.productEvents.some(
      (event) =>
        event.name === 'SCAN_COMPLETED' &&
        event.entityId &&
        event.createdAt >= after &&
        event.createdAt >= click.createdAt &&
        event.createdAt <= now &&
        added.some(
          (project) =>
            project.entityId === event.entityId &&
            project.createdAt <= event.createdAt,
        ),
    );
    if (successful) row.firstScan++;
  }
  return {
    model: 'unique-browser-cta' as const,
    trackingSince:
      [...firstClicks.values()].sort(
        (a, b) => a.event.createdAt.getTime() - b.event.createdAt.getTime(),
      )[0]?.event.createdAt || null,
    rows: [...rows.values()].sort(
      (a, b) =>
        b.visitors - a.visitors ||
        a.path.localeCompare(b.path) ||
        a.cta.localeCompare(b.cta),
    ),
  };
}
