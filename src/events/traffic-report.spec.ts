import { ConfigService } from '@nestjs/config';
import { EventsService } from './events.service';
import {
  TAG_GENERATOR_EVENTS,
  TAG_GENERATOR_PATH as path,
} from './tag-generator';
import { TAG_HELPER_EVENTS, TAG_HELPER_PATH } from './tag-helper';
import type { PrismaService } from '../prisma/prisma.service';
import type { AcquisitionEvent } from './acquisition';

const at = (hours: number) => new Date(Date.now() + hours * 3600000);
const id = (n: number) =>
  '11111111-1111-4111-8111-' + String(n).padStart(12, '0');
const page = (
  n: number,
  trafficClass: string | null = 'browser',
): AcquisitionEvent => ({
  visitorId: id(n),
  name: 'PAGE_VISIT',
  source: 'dsgners-coffee-tags',
  entityId: path,
  landingPath: '/',
  attributionKind: 'observed-visit',
  trafficClass,
  createdAt: at(-3),
});
const click = (n: number, trafficClass: string | null = 'browser') => ({
  ...page(n, trafficClass),
  name: 'CTA_CLICK',
  entityId: path + '#generator_register',
  attributionKind: 'client-click',
  createdAt: at(-2),
});
const utility = (
  n: number,
  name: string,
  trafficClass: string | null = 'browser',
) => ({
  ...page(n, trafficClass),
  name,
  attributionKind: 'client-utility',
  createdAt: at(-2),
});
const account = (n: number, hours: number) => ({
  id: 'user-' + n,
  createdAt: at(hours),
  email: 'u' + n + '@example.test',
  productEvents: [
    { ...page(n, null), name: 'REGISTERED', createdAt: at(hours + 0.1) },
  ],
});

function report(
  events: AcquisitionEvent[],
  users: ReturnType<typeof account>[] = [],
) {
  const tx = {
    $executeRawUnsafe: jest.fn().mockResolvedValue(0),
    user: { findMany: jest.fn().mockResolvedValue(users) },
    productEvent: {
      findMany: jest.fn().mockResolvedValue(events),
      findFirst: jest.fn().mockResolvedValue(null),
    },
  };
  const prisma = {
    $transaction: (fn: (value: typeof tx) => Promise<unknown>) => fn(tx),
  };
  return new EventsService(
    prisma as unknown as PrismaService,
    new ConfigService(),
  ).funnel();
}

const noRevisions = {
  revisionCompared: 0,
  revisionCopied: 0,
  revisionDownloadStarted: 0,
};

describe('Traffic quality and tag generator in the admin report', () => {
  it('measures title results per mode and visitor only after a real tool visit', async () => {
    const tool = '/behance-title-generator';
    const visit = (n: number) => ({
      ...page(n),
      entityId: tool,
      landingPath: tool,
      source: 'dprofile-lookbook',
    });
    const action = (n: number, name: string, mode = 'custom') => ({
      ...utility(n, 'CASE_TOOL_' + name),
      entityId: tool + '#' + mode,
    });
    const result = await report([
      action(1, 'REVISION_COMPARED'),
      action(1, 'REVISION_COMPARED'),
      action(1, 'REVISION_COPIED'),
      action(2, 'REVISION_DOWNLOAD_STARTED', 'example'),
      action(6, 'REVISION_COPIED'),
      { ...action(2, 'REVISION_COPIED'), trafficClass: 'bot' },
      action(1, 'GENERATED'),
      visit(1),
      visit(1),
      visit(2),
      action(1, 'GENERATED'),
      action(1, 'COPIED'),
      action(1, 'COPIED'),
      action(1, 'SAVED'),
      action(1, 'GENERATED', 'example'),
      action(1, 'TO_TAGS', 'example'),
      action(2, 'GENERATED'),
      action(2, 'TO_TAGS'),
      action(2, 'SAVED', 'example'),
      // Missing visit, unrelated tool or malformed action.
      page(3),
      action(3, 'SAVED'),
      action(4, 'SAVED'),
      action(2, 'COPIED', 'other'),
      { ...action(2, 'COPIED'), entityId: path + '#custom' },
      { ...action(2, 'COPIED'), attributionKind: 'client-click' },
      { ...action(2, 'COPIED'), source: 'private' },
      { ...action(2, 'COPIED'), createdAt: at(-4) },
      { ...action(2, 'COPIED'), createdAt: at(1) },
      // QA applies to the whole visitor. Bot/probe status applies to one request.
      { ...visit(5), trafficClass: 'bot' },
      action(5, 'SAVED'),
      { ...action(2, 'COPIED'), trafficClass: 'probe' },
      visit(6),
      action(6, 'SAVED'),
      { ...click(6), isInternal: true },
      { ...visit(7), createdAt: at(-31 * 24) },
      action(7, 'GENERATED'),
      { ...visit(8), landingPath: null },
      action(8, 'GENERATED'),
    ]);
    expect(result.caseTools[0]).toEqual({
      path: tool,
      visitors: 2,
      modes: [
        {
          mode: 'custom',
          ...noRevisions,
          revisionCompared: 1,
          revisionCopied: 1,
          activeVisitors: 2,
          generated: 2,
          copied: 1,
          saved: 1,
          toTags: 1,
          toDescription: 0,
        },
        {
          mode: 'example',
          ...noRevisions,
          revisionDownloadStarted: 1,
          activeVisitors: 2,
          generated: 1,
          copied: 0,
          saved: 1,
          toTags: 1,
          toDescription: 0,
        },
      ],
    });
    expect(result.caseTools[1].visitors).toBe(0);
    expect(result.tagGenerator.totals).toMatchObject({
      visitors: 1,
      edited: 0,
      copied: 0,
    });
  });
  it('keeps handoffs separate from arrivals and counts external browsers uniquely per tool and mode', async () => {
    const title = '/behance-title-generator';
    const description = '/behance-description-generator';
    const visit = (n: number, tool = description) => ({
      ...page(n),
      entityId: tool,
      landingPath: title,
    });
    const action = (
      n: number,
      name: string,
      tool = description,
      mode = 'custom',
    ) => ({
      ...utility(n, 'CASE_TOOL_' + name),
      entityId: tool + '#' + mode,
      landingPath: title,
    });
    const download = (n: number) => action(n, 'DOWNLOAD_STARTED');
    const result = await report([
      visit(1, title),
      action(1, 'TO_DESCRIPTION', title),
      action(1, 'TO_DESCRIPTION', title),
      visit(1),
      visit(1),
      action(1, 'GENERATED'),
      download(1),
      download(1),
      action(1, 'COPIED'),
      action(1, 'SAVED'),
      action(1, 'TO_TAGS'),
      action(1, 'GENERATED', description, 'example'),
      action(1, 'DOWNLOAD_STARTED', description, 'example'),
      visit(2, title),
      action(2, 'TO_DESCRIPTION', title, 'example'),
      download(2),
      visit(3),
      action(3, 'COPIED'),
      action(3, 'COPIED'),
      // Wrong-tool events cannot manufacture an active visitor.
      visit(4),
      action(4, 'TO_DESCRIPTION'),
      visit(4, title),
      action(4, 'DOWNLOAD_STARTED', title),
      visit(5),
      download(5),
      { ...visit(5, title), isInternal: true },
      { ...visit(6), trafficClass: 'bot' },
      download(6),
      visit(7),
      { ...download(7), trafficClass: 'probe' },
      { ...download(7), trafficClass: 'bot' },
      { ...download(7), createdAt: at(-5) },
      { ...download(7), landingPath: '/private' },
    ]);
    expect(result.caseTools.slice(0, 2)).toEqual([
      {
        path: title,
        visitors: 3,
        modes: ['custom', 'example'].map((mode) => ({
          mode,
          ...noRevisions,
          activeVisitors: 1,
          generated: 0,
          copied: 0,
          saved: 0,
          toTags: 0,
          toDescription: 1,
        })),
      },
      {
        path: description,
        visitors: 4,
        modes: [
          {
            mode: 'custom',
            ...noRevisions,
            activeVisitors: 2,
            generated: 1,
            copied: 2,
            saved: 1,
            toTags: 1,
            downloadStarted: 1,
          },
          {
            mode: 'example',
            ...noRevisions,
            activeVisitors: 1,
            generated: 1,
            copied: 0,
            saved: 0,
            toTags: 0,
            downloadStarted: 1,
          },
        ],
      },
    ]);
    expect(result.tagGenerator.totals.visitors).toBe(0);
    expect(result.acquisition.totals.visitors).toBe(5);
  });
  it('counts completed cover actions per browser and mode, excluding QA, bots and invalid observations', async () => {
    const cover = '/behance-cover-checker';
    const visit = (n: number) => ({
      ...page(n),
      entityId: cover,
      landingPath: cover,
    });
    const action = (n: number, name: string, mode = 'custom') => ({
      ...utility(n, 'CASE_TOOL_' + name),
      entityId: cover + '#' + mode,
      landingPath: cover,
    });
    const result = await report([
      visit(1),
      visit(1),
      action(1, 'CHECKED'),
      action(1, 'CHECKED'),
      action(1, 'RECHECKED'),
      action(1, 'RECHECKED'),
      action(1, 'DOWNLOAD_STARTED'),
      action(1, 'COPIED'),
      action(1, 'CHECKED', 'example'),
      action(1, 'COPIED', 'example'),
      visit(2),
      action(2, 'CHECKED'),
      action(2, 'COPIED'),
      action(2, 'COPIED'),
      visit(3),
      action(3, 'SAVED'),
      action(3, 'GENERATED'),
      action(3, 'TO_TAGS'),
      action(3, 'CHECKED', 'bad'),
      { ...action(3, 'CHECKED'), createdAt: at(-4) },
      { ...action(3, 'CHECKED'), trafficClass: 'bot' },
      { ...action(3, 'DOWNLOAD_STARTED'), trafficClass: 'probe' },
      visit(4),
      action(4, 'CHECKED'),
      { ...click(4), isInternal: true },
      { ...visit(5), trafficClass: 'bot' },
      action(5, 'CHECKED'),
      { ...visit(6), trafficClass: 'unknown' },
      action(6, 'RECHECKED'),
      page(7),
      action(7, 'CHECKED'),
      // Copy and download are shared event names, scoped by the tool's entity.
      { ...visit(8), entityId: '/behance-description-generator' },
      action(8, 'DOWNLOAD_STARTED'),
      action(8, 'COPIED'),
      {
        ...action(8, 'CHECKED'),
        entityId: '/behance-description-generator#custom',
      },
    ]);
    expect(result.caseTools.find((item) => item.path === cover)).toEqual({
      path: cover,
      visitors: 3,
      modes: [
        {
          mode: 'custom',
          ...noRevisions,
          activeVisitors: 2,
          checked: 2,
          rechecked: 1,
          copied: 2,
          downloadStarted: 1,
        },
        {
          mode: 'example',
          ...noRevisions,
          activeVisitors: 1,
          checked: 1,
          rechecked: 0,
          copied: 1,
          downloadStarted: 0,
        },
      ],
    });
    expect(result.caseTools[1].modes[0].activeVisitors).toBe(0);
  });
  async function checkScopedActions(target: string, origin: string) {
    const visit = (n: number, tool = target) => ({
      ...page(n),
      entityId: tool,
      landingPath: origin,
    });
    const action = (
      n: number,
      name: string,
      mode = 'custom',
      tool = target,
    ) => ({
      ...utility(n, 'CASE_TOOL_' + name),
      entityId: tool + '#' + mode,
      landingPath: origin,
    });
    const result = await report([
      visit(1, origin),
      action(1, 'CHECKED', 'custom', origin),
      action(1, 'DOWNLOAD_STARTED', 'example', origin),
      visit(1),
      visit(1),
      action(1, 'CHECKED'),
      action(1, 'CHECKED'),
      action(1, 'RECHECKED'),
      action(1, 'RECHECKED'),
      action(1, 'COPIED'),
      action(1, 'CHECKED', 'example'),
      action(1, 'COPIED', 'example'),
      visit(2),
      action(2, 'CHECKED'),
      action(2, 'DOWNLOAD_STARTED'),
      action(2, 'DOWNLOAD_STARTED'),
      visit(3, origin),
      action(3, 'CHECKED'),
      visit(4),
      action(4, 'CHECKED'),
      { ...visit(4, origin), isInternal: true },
      { ...visit(5), trafficClass: 'bot' },
      action(5, 'CHECKED'),
      visit(6),
      { ...action(6, 'COPIED'), trafficClass: 'bot' },
      { ...action(6, 'DOWNLOAD_STARTED'), trafficClass: 'probe' },
      { ...action(6, 'CHECKED'), createdAt: at(-4) },
      action(6, 'SAVED'),
      action(6, 'GENERATED'),
      action(6, 'CHECKED', 'unknown'),
    ]);
    expect(result.caseTools.find((item) => item.path === target)).toEqual({
      path: target,
      visitors: 3,
      modes: [
        {
          mode: 'custom',
          ...noRevisions,
          activeVisitors: 2,
          checked: 2,
          rechecked: 1,
          copied: 1,
          downloadStarted: 1,
        },
        {
          mode: 'example',
          ...noRevisions,
          activeVisitors: 1,
          checked: 1,
          rechecked: 0,
          copied: 1,
          downloadStarted: 0,
        },
      ],
    });
    expect(result.caseTools.find((item) => item.path === origin)).toMatchObject(
      {
        visitors: 2,
        modes: [
          {
            mode: 'custom',
            checked: 1,
            rechecked: 0,
            copied: 0,
            downloadStarted: 0,
          },
          {
            mode: 'example',
            checked: 0,
            rechecked: 0,
            copied: 0,
            downloadStarted: 1,
          },
        ],
      },
    );
    expect(result.acquisition.totals.visitors).toBe(4);
  }
  it.each([
    ['/behance-project-audit', '/behance-cover-checker'],
    ['/behance-competitor-analysis', '/behance-project-audit'],
    ['/behance-cover-checker', '/behance-competitor-analysis'],
  ])(
    'counts actions on %s separately from visits and actions on %s',
    checkScopedActions,
  );

  it('keeps zeroes for published tools without inventing visitors', async () => {
    const result = await report([]);
    expect(result.caseTools).toHaveLength(5);
    expect(result.caseTools.slice(0, 2)).toEqual(
      [
        { path: '/behance-title-generator', extra: { toDescription: 0 } },
        {
          path: '/behance-description-generator',
          extra: { downloadStarted: 0 },
        },
      ].map(({ path, extra }) => ({
        path,
        visitors: 0,
        modes: ['custom', 'example'].map((mode) => ({
          mode,
          ...noRevisions,
          activeVisitors: 0,
          generated: 0,
          copied: 0,
          saved: 0,
          toTags: 0,
          ...extra,
        })),
      })),
    );
    expect(result.caseTools.slice(2)).toEqual(
      [
        '/behance-cover-checker',
        '/behance-project-audit',
        '/behance-competitor-analysis',
      ].map((path) => ({
        path,
        visitors: 0,
        modes: ['custom', 'example'].map((mode) => ({
          mode,
          ...noRevisions,
          activeVisitors: 0,
          checked: 0,
          rechecked: 0,
          copied: 0,
          downloadStarted: 0,
        })),
      })),
    );
  });

  it('uses the same traffic filter for all public reports without erasing real signups', async () => {
    const events = [
      'bot',
      'probe',
      'unknown',
      null,
      'browser',
      'browser',
    ].flatMap((cls, n) => [
      page(n, cls),
      click(n, cls),
      utility(n, TAG_GENERATOR_EVENTS.edit, cls),
      utility(n, TAG_GENERATOR_EVENTS.csv, cls),
    ]);
    const result = await report(
      [
        ...events,
        { ...click(4, 'probe'), isInternal: true },
        { ...page(6), createdAt: at(-31 * 24) },
        { ...page(7), createdAt: at(1) },
        // A crawler sharing a UUID must not consume or taint its browser's actions.
        page(5, 'bot'),
        utility(5, TAG_GENERATOR_EVENTS.copy, 'bot'),
        {
          ...utility(5, TAG_HELPER_EVENTS.copy, 'probe'),
          entityId: TAG_HELPER_PATH,
        },
        utility(5, TAG_GENERATOR_EVENTS.edit),
        click(5),
      ],
      [account(5, -1), account(3, -1), account(4, -1)],
    );
    expect(result.trafficQuality).toEqual({
      browser: 1,
      internal: 1,
      bot: 2,
      probe: 1,
      unknown: 1,
      legacy: 1,
    });
    expect(result.traffic).toEqual([
      { source: 'dsgners-coffee-tags', sessions: 1 },
    ]);
    expect(result.acquisition.totals).toMatchObject({
      visitors: 1,
      registered: 1,
      tagHelperCopied: 0,
    });
    expect(result.stages[0].users).toBe(2);
    expect(result.acquisition.unattributedRegistrations).toBe(1);
    expect(result.interactions.rows).toHaveLength(1);
    expect(result.interactions.rows[0]).toMatchObject({
      visitors: 1,
      registered: 1,
    });
    const counts = {
      visitors: 1,
      edited: 1,
      copied: 0,
      csvStarted: 1,
      registerClicks: 1,
      registered: 1,
    };
    expect(result.tagGenerator).toMatchObject({
      totals: counts,
      groups: [{ source: 'dsgners-coffee-tags', ...counts }],
    });
  });

  it('separates actions, avoids manufactured visits and uses the visit source', async () => {
    const result = await report(
      [
        page(1),
        { ...page(2), source: 'google' },
        { ...utility(1, TAG_GENERATOR_EVENTS.copy), source: 'referral' },
        { ...utility(1, TAG_GENERATOR_EVENTS.edit), createdAt: at(-4) },
        { ...utility(1, TAG_GENERATOR_EVENTS.csv), createdAt: at(1) },
        { ...utility(2, TAG_GENERATOR_EVENTS.csv), entityId: TAG_HELPER_PATH },
        { ...click(2), entityId: '/#landing_register' },
        utility(3, TAG_GENERATOR_EVENTS.edit),
        { ...page(3), entityId: '/' },
        { ...page(4), attributionKind: null, landingPath: null },
      ],
      [account(2, -4)],
    );
    expect(result.tagGenerator.totals).toEqual({
      visitors: 2,
      edited: 0,
      copied: 1,
      csvStarted: 0,
      registerClicks: 0,
      registered: 0,
    });
    expect(result.tagGenerator.groups).toMatchObject([
      { source: 'dsgners-coffee-tags', visitors: 1, copied: 1 },
      { source: 'google', visitors: 1, copied: 0 },
    ]);
  });
  it('deduplicates visitors per action in each mode and across modes including older clients', async () => {
    const { edit, copy, csv } = TAG_GENERATOR_EVENTS;
    const event = (n: number, name: string, mode: string) => ({
      ...utility(n, name),
      entityId: path + '#' + mode,
    });
    const result = await report([
      page(1),
      page(2),
      page(3),
      event(1, edit, 'description'),
      event(1, edit, 'description'),
      event(1, edit, 'manual'),
      event(1, copy, 'manual'),
      event(1, copy, 'manual'),
      event(1, csv, 'example'),
      event(1, csv, 'example'),
      event(2, edit, 'description'),
      event(2, copy, 'example'),
      event(2, csv, 'manual'),
      utility(1, edit),
      utility(2, copy),
      utility(3, csv),
      click(3),
    ]);
    const totals = {
      visitors: 3,
      edited: 2,
      copied: 2,
      csvStarted: 3,
      registerClicks: 1,
      registered: 0,
    };
    expect(result.tagGenerator.totals).toEqual(totals);
    expect(result.tagGenerator.groups).toEqual([
      { source: 'dsgners-coffee-tags', ...totals },
    ]);
    expect(result.tagGenerator.modes).toEqual([
      { mode: 'description', edited: 2, copied: 0, csvStarted: 0 },
      { mode: 'manual', edited: 1, copied: 1, csvStarted: 1 },
      { mode: 'example', edited: 0, copied: 1, csvStarted: 1 },
    ]);
  });

  it('counts only observed external browser visits and rejects unrecognized, stale or unrelated mode events', async () => {
    const action = (n: number) => ({
      ...utility(n, TAG_GENERATOR_EVENTS.edit),
      entityId: path + '#description',
    });
    const result = await report([
      page(1),
      page(2, 'bot'),
      page(3),
      { ...page(4), entityId: '/' },
      page(5),
      { ...action(1), createdAt: at(-4) },
      { ...action(1), createdAt: at(1) },
      { ...action(1), entityId: path + '#unknown' },
      { ...action(1), entityId: path + '#example#manual' },
      { ...action(1), attributionKind: 'client-click' },
      { ...action(1), trafficClass: 'probe' },
      action(2),
      action(3),
      { ...click(3), isInternal: true },
      action(4),
      { ...action(5), source: 'bad' },
      { ...action(5), landingPath: '/invalid' },
      action(6),
    ]);
    expect(result.tagGenerator.totals.edited).toBe(0);
    expect(result.tagGenerator.modes).toEqual(
      ['description', 'manual', 'example'].map((mode) => ({
        mode,
        edited: 0,
        copied: 0,
        csvStarted: 0,
      })),
    );
  });

  it('links search guide visitors to the exact shortcut and a separately observed picker', async () => {
    const guidePath = TAG_HELPER_PATH;
    const guide = (n: number, source = 'google') => ({
      ...page(n),
      source,
      landingPath: guidePath,
      entityId: guidePath,
      createdAt: at(-4),
    });
    const shortcut = (n: number) => ({
      ...click(n),
      entityId: guidePath + '#guide_tags_generator',
    });
    const result = await report([
      guide(1),
      shortcut(1),
      shortcut(1),
      { ...page(1), source: 'google', landingPath: guidePath },
      guide(2),
      shortcut(2),
      page(2, 'probe'),
      guide(3, 'yandex'),
      page(3),
      click(3),
      guide(4, 'direct'),
      shortcut(4),
      page(4),
      { ...guide(5), isInternal: true },
      shortcut(5),
      page(5),
      { ...guide(6), landingPath: '/' },
      shortcut(6),
      page(6),
      { ...guide(7), trafficClass: 'bot' },
      shortcut(7),
      page(7),
    ]);
    expect(result.tagGenerator.guideSearch).toEqual([
      { source: 'google', visitors: 2, clicked: 2, opened: 1 },
      { source: 'yandex', visitors: 1, clicked: 0, opened: 0 },
    ]);
  });
  it('does not use a QA run as the first recorded visitor or click', async () => {
    const result = await report([
      page(1),
      { ...click(1), isInternal: true },
      page(2, 'bot'),
      click(2, 'probe'),
    ]);
    expect(result.acquisition.trackingSince).toBeNull();
    expect(result.interactions.trackingSince).toBeNull();
    expect(result.tagGenerator.totals.visitors).toBe(0);
  });
});
