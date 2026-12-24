import { entryStep, summarizeEntries } from './entry';
import { type AcquisitionEvent } from './acquisition';
import { randomUUID } from 'node:crypto';
import { EventsService } from './events.service';
import { type PrismaService } from '../prisma/prisma.service';
import { ConfigService } from '@nestjs/config';

const visitorId = randomUUID(),
  entryId = randomUUID(),
  other = randomUUID();
const entry = { entryId, entrySource: 'dsgners-coffee-tags' };
const next = { entryId: other, entrySource: 'dsgners-schedule' };
const now = new Date(500),
  at = new Date(100);
function step(
  name: string,
  entityId: string,
  ctx: { entryId: string; entrySource: string } = entry,
) {
  return {
    ...entryStep(
      ctx,
      { name, entityId, visitorId, trafficClass: 'browser' },
      false,
    )[0],
    createdAt: at,
  };
}

it.each([
  'rank-behance',
  'rank-tg-01',
  'rank-tg-02',
  'rank-tg-03',
  'rank-tg-04',
  'rank-tg-05',
])('attributes only successful user scans for %s', (source) => {
  const landing = step('PAGE_VISIT', '/', { entryId, entrySource: source });
  const user = {
    id: 'rank',
    createdAt: new Date(200),
    productEvents: [
      'REGISTERED',
      'ENTRY_SIGNUP',
      'PROJECT_ADDED',
      'SCAN_COMPLETED',
    ].map((name) => ({
      name,
      visitorId,
      entityId: entryId,
      createdAt: new Date(250),
      source: name === 'SCAN_COMPLETED' ? 'scheduled' : source,
    })),
  };
  const report = () =>
    summarizeEntries([landing], [user], new Set(), new Date(0), now);
  expect(report()).toMatchObject([{ source, entries: 1, scans: 0 }]);
  user.productEvents[3].source = 'user';
  expect(report()).toMatchObject([{ source, projects: 1, scans: 1 }]);
});

it('counts one accepted homepage link separately from plain registration', () => {
  const ctx = { entryId, entrySource: 'rank-tg-01' };
  const landing = step('PAGE_VISIT', '/', ctx);
  const auth = step('PAGE_VISIT', '/auth', ctx);
  const register = step('CTA_CLICK', '/#landing_register', ctx);
  const submit = step('CTA_CLICK', '/#landing_project_submit', ctx);
  const report = (...events: AcquisitionEvent[]) =>
    summarizeEntries(
      [landing, auth, ...events],
      [],
      new Set(),
      new Date(0),
      now,
    );
  expect(report(register)).toMatchObject([{ submitted: 0, auth: 1 }]);
  expect(report(submit, submit)).toMatchObject([
    { entries: 1, submitted: 1, auth: 1, registered: 0 },
  ]);
});

it('keeps old deduplication but counts a second landing on the same path', async () => {
  const createMany = jest
    .fn<
      Promise<{ count: number }>,
      [
        {
          data: (Parameters<typeof entryStep>[1] & {
            source: string;
            dedupeKey: string;
          })[];
        },
      ]
    >()
    .mockResolvedValue({ count: 1 });
  const productEvent = {
    createMany,
    findFirst: jest.fn().mockResolvedValue(null),
  };
  const service = new EventsService(
    { productEvent } as unknown as PrismaService,
    new ConfigService(),
  );
  for (const ctx of [entry, entry, next])
    await service.visit(
      visitorId,
      '/demo',
      'direct',
      '/',
      false,
      'browser',
      ctx,
    );
  const [first, reload, second] = createMany.mock.calls.map(
    ([arg]) => arg.data,
  );
  expect(first).toEqual(reload);
  expect(first[0]).toEqual(second[0]);
  expect(second[0].source).toBe('direct');
  expect(second[1].source).toBe('dsgners-schedule');
  expect(second[1].dedupeKey).not.toBe(first[1].dedupeKey);
  expect(
    entryStep({ ...entry, entrySource: 'private' }, first[0], false),
  ).toEqual([]);
  await expect(
    service.demoPreview(visitorId, '/auth', 'direct'),
  ).rejects.toThrow();
});
it('counts only observed external entries, binds one registration and excludes scheduled scans', () => {
  const first = step('PAGE_VISIT', '/demo');
  const events: AcquisitionEvent[] = [
    first,
    first,
    step('DEMO_PREVIEW', '/demo'),
    step('CTA_CLICK', '/demo#demo_project_submit'),
    step('CASE_TOOL_GENERATED', '/behance-description-generator#example', next),
    step('PAGE_VISIT', '/behance-description-generator', next),
    step('PAGE_VISIT', '/auth', next),
    { ...first, visitorId: randomUUID(), trafficClass: 'bot' },
    { ...first, visitorId: randomUUID(), isInternal: true },
    step('PAGE_VISIT', '/', { ...entry, entryId: 'qa' }),
    step('TAG_GENERATOR_COPIED', '/behance-tag-generator#manual', {
      ...entry,
      entryId: randomUUID(),
    }),
  ];
  const user = {
    id: 'a',
    createdAt: new Date(200),
    productEvents: [
      'ENTRY_SIGNUP',
      'REGISTERED',
      'EMAIL_VERIFIED',
      'PROJECT_ADDED',
      'SCAN_COMPLETED',
      'PAYMENT_COMPLETED',
    ].map((name) => ({
      name,
      visitorId,
      entityId: other,
      createdAt: new Date(205),
      source: name === 'SCAN_COMPLETED' ? 'scheduled' : 'robokassa-test',
    })),
  };
  const report = () =>
    summarizeEntries(events, [user], new Set(), new Date(0), now);
  expect(report()).toMatchObject([
    { entries: 1, demo: 1, submitted: 1, registered: 0 },
    {
      entries: 1,
      auth: 1,
      examples: 1,
      results: 0,
      registered: 1,
      verified: 1,
      projects: 1,
      scans: 0,
      paid: 0,
    },
  ]);
  user.productEvents[4].source = 'user';
  expect(report()[1].scans).toBe(1);
  expect(
    summarizeEntries(events, [user], new Set([visitorId]), new Date(0), now),
  ).toEqual([]);
});

it.each(['telegram-cover', 'telegram-review'])(
  'counts %s review visits once and excludes QA',
  (entrySource) => {
    const visit = step('PAGE_VISIT', '/demo', { entryId, entrySource });
    const check = {
      ...step('PAGE_VISIT', '/demo', { entryId: other, entrySource }),
      isInternal: true,
    };
    expect(
      summarizeEntries([visit, visit, check], [], new Set(), new Date(0), now),
    ).toMatchObject([{ source: entrySource, entries: 1, scans: 0 }]);
  },
);
