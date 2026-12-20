import {
  ACQUISITION_SOURCES,
  cleanVisitor,
  type AcquisitionEvent,
  type AcquisitionUser,
} from './acquisition';

export const ENTRY_SOURCES = [
  ...ACQUISITION_SOURCES,
  'dsgners-stats',
  'dsgners-diary',
  'dsgners-control',
  'telegram-review',
  'telegram-cover',
  'unikist',
  'product-radar',
  'toools',
] as const;
export type Entry = { entryId?: string; entrySource?: string };

// Companion observations keep historical first-touch rows and their unique keys intact.
export function entryStep(
  entry: Entry | undefined,
  event: {
    name: string;
    entityId: string;
    visitorId: string;
    trafficClass: string;
  },
  isInternal: boolean,
) {
  const id = cleanVisitor(entry?.entryId);
  const source = entry?.entrySource;
  if (!id || !source || !(ENTRY_SOURCES as readonly string[]).includes(source))
    return [];
  const [path, detail] = event.entityId.split('#');
  const step = detail ? event.name + '#' + detail : event.name;
  return [
    {
      name: 'ENTRY_STEP',
      visitorId: event.visitorId,
      entityId: id,
      source,
      landingPath: path,
      attributionKind: step,
      trafficClass: event.trafficClass,
      isInternal,
      dedupeKey: [
        'entry-v1',
        event.trafficClass,
        event.visitorId,
        id,
        event.name,
        event.entityId,
      ].join(':'),
    },
  ];
}

function totals(source: string) {
  return {
    source,
    entries: 0,
    demo: 0,
    examples: 0,
    results: 0,
    submitted: 0,
    auth: 0,
    registered: 0,
    verified: 0,
    projects: 0,
    scans: 0,
    paid: 0,
  };
}

export function summarizeEntries(
  events: AcquisitionEvent[],
  users: AcquisitionUser[],
  internal: Set<string>,
  since: Date,
  now: Date,
) {
  const visits = new Map<
    string,
    { source: string; steps: Set<string>; at: number }
  >();
  const signups = new Map<string, AcquisitionUser>();
  for (const user of users) {
    const registration = user.productEvents.find(
      (e) => e.name === 'REGISTERED',
    );
    const link = user.productEvents.find((e) => e.name === 'ENTRY_SIGNUP');
    if (
      !registration?.visitorId ||
      !link?.entityId ||
      registration.visitorId !== link.visitorId ||
      registration.isInternal ||
      link.isInternal ||
      user.createdAt < since ||
      user.createdAt > now
    )
      continue;
    signups.set(registration.visitorId + ':' + link.entityId, user);
  }
  for (const e of events) {
    if (
      e.name !== 'ENTRY_STEP' ||
      e.trafficClass !== 'browser' ||
      e.isInternal ||
      !e.visitorId ||
      internal.has(e.visitorId) ||
      !e.entityId ||
      !e.source ||
      !e.attributionKind ||
      e.createdAt > now
    )
      continue;
    const key = e.visitorId + ':' + e.entityId;
    const v = visits.get(key) ?? {
      source: e.source,
      steps: new Set<string>(),
      at: Infinity,
    };
    if (v.source !== e.source) continue;
    const step = e.attributionKind;
    if (step === 'PAGE_VISIT') {
      v.at = Math.min(v.at, e.createdAt.getTime());
      if (e.landingPath === '/auth') v.steps.add('auth');
    }
    v.steps.add(step);
    visits.set(key, v);
  }
  const groups = new Map<string, ReturnType<typeof totals>>();
  for (const [key, v] of visits) {
    if (!Number.isFinite(v.at) || v.at < since.getTime()) continue;
    const g = groups.get(v.source) ?? totals(v.source);
    groups.set(v.source, g);
    g.entries++;
    if (v.steps.has('DEMO_PREVIEW')) g.demo++;
    if (v.steps.has('auth')) g.auth++;
    if (
      [...v.steps].some(
        (s) => s.startsWith('CTA_CLICK#') && s.endsWith('_project_submit'),
      )
    )
      g.submitted++;
    const actions = [...v.steps].filter((s) =>
      /^(CASE_TOOL_(GENERATED|CHECKED|RECHECKED)|TAG_GENERATOR_COPIED)#/.test(
        s,
      ),
    );
    if (actions.some((s) => s.endsWith('#example'))) g.examples++;
    if (actions.some((s) => /#(custom|manual|description)$/.test(s)))
      g.results++;
    const u = signups.get(key);
    if (!u || u.createdAt.getTime() < v.at) continue;
    g.registered++;
    const done = (
      name: string,
      filter: (source?: string) => boolean = () => true,
    ) =>
      u.productEvents.some(
        (e) =>
          e.name === name &&
          e.createdAt >= u.createdAt &&
          e.createdAt <= now &&
          filter(e.source),
      );
    if (done('EMAIL_VERIFIED')) g.verified++;
    if (done('PROJECT_ADDED')) g.projects++;
    if (done('SCAN_COMPLETED', (s) => s === 'user')) g.scans++;
    if (done('PAYMENT_COMPLETED', (s) => s !== 'robokassa-test')) g.paid++;
  }
  return [...groups.values()].sort(
    (a, b) => b.entries - a.entries || a.source.localeCompare(b.source),
  );
}
