import { BadRequestException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AdminGuard } from '../admin/guards/admin.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { PublicCountsController } from './public-counts.controller';
import { bucket, dayKey, increment, publicReport } from './public-counts';
import { countedPages } from './countedPages';

const base = { path: '/help', source: 'google', metric: 'entry' };
const browser = {
  origin: 'https://beranked.domcraft.digital',
  'user-agent': 'Mozilla/5.0 Chrome/131.0',
};
describe('daily public counters', () => {
  it.each(countedPages)('accepts a fixed public path %s', (path) => {
    expect(bucket({ ...base, path })).toEqual({ ...base, path });
  });
  it.each([
    null,
    [],
    ...[
      'tag-generator/result',
      'tag-generator/submit/private',
      'tag-generator/result/description/leak',
      'tag-generator/mybrief/description',
    ].map((metric) => ({
      path: '/behance-tag-generator',
      metric,
      source: '-',
    })),
    { path: '/help', metric: 'tag-generator/result/description', source: '-' },
    { visitorId: 'abc' },
    { path: '/auth' },
    { path: '/guides/unpublished' },
    { path: '/help?secret=x' },
    { path: '/admin' },
    { source: 'http://example.test' },
    { source: 'site-031' },
    { source: ['direct'] },
    { metric: 'reload' },
    { metric: 'navigate' },
    { metric: 'demo', source: '-' },
    { metric: 'cta/demo_project_submit', source: '-' },
    {
      metric: 'tag-generator/edit/manual/secret',
      source: '-',
      path: '/behance-tag-generator',
    },
  ])('rejects invalid bucket %#', (value) => {
    expect(() =>
      bucket(value && !Array.isArray(value) ? { ...base, ...value } : value),
    ).toThrow(BadRequestException);
  });
  it.each([
    ...[
      'started',
      'submit',
      'empty',
      'link',
      'unmatched',
      'failed',
      'result',
      'quick',
      'blank',
      'copy_request',
      'copy_failed',
    ].map((step) => [
      '/behance-tag-generator',
      'tag-generator/' + step + '/description',
    ]),
    ['/behance-tag-generator', 'tag-generator/result/example'],
    ['/behance-tag-generator', 'tag-generator/copy_request/manual'],
    ['/help', 'reload'],
    ['/', 'navigate'],
    ['/demo', 'demo'],
    ['/demo', 'cta/demo_project_submit'],
    ['/behance-tag-generator', 'tag-generator/copy/example'],
    ['/behance-cover-checker', 'case-tool/check/custom'],
  ])('separates actions and views %s %s', (path, metric) => {
    expect(bucket({ path, metric, source: '-' }).metric).toBe(metric);
  });
  it.each([
    { 'user-agent': 'Googlebot/2.1' },
    { 'user-agent': 'Mozilla/5.0 HeadlessChrome/128.0' },
    { 'x-beranked-qa': '1' },
    { origin: 'https://example.test' },
    { authorization: 'test' },
    { 'sec-fetch-site': 'cross-site' },
  ])('skips non-public samples %#', async (extra) => {
    const write = jest.fn();
    const ctl = new PublicCountsController({
      $executeRaw: write,
    } as unknown as PrismaService);
    await ctl.count(base, { ...browser, ...extra });
    expect(write).not.toHaveBeenCalled();
  });
  it('passes only fixed keys and local calendar day to the database', async () => {
    const write = jest.fn();
    const db = { $executeRaw: write } as unknown as PrismaService;
    await increment(db, base, new Date('2026-12-31T19:00:00Z'));
    expect(write).toHaveBeenCalledWith(
      expect.anything(),
      '2027-01-01',
      '/help',
      'google',
      'entry',
    );
    expect(dayKey(new Date('2026-12-31T18:59:59Z'))).toBe('2026-12-31');
    await new PublicCountsController(db).count(base, browser);
    expect(write).toHaveBeenCalledTimes(2);
  });
  it('guards the report and returns distinct local dates', async () => {
    const guards: unknown = Reflect.getMetadata(
      GUARDS_METADATA,
      Object.getOwnPropertyDescriptor(
        PublicCountsController.prototype,
        'report',
      )!.value as object,
    );
    expect(guards).toEqual([JwtAuthGuard, AdminGuard]);
    const findMany = jest
      .fn()
      .mockResolvedValue([{ ...base, day: new Date('2026-12-30'), count: 3 }]);
    const db = { publicDailyCount: { findMany } } as unknown as PrismaService;
    expect(await publicReport(db, new Date('2026-12-31T19:00:00Z'))).toEqual({
      today: '2027-01-01',
      videoRows: [],
      rows: [],
      archive: {
        today: '2027-01-01',
        videoRows: [],
        rows: [{ ...base, day: '2026-12-30', count: 3 }],
      },
    });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          day: { gte: new Date('2026-12-03'), lte: new Date('2027-01-01') },
        },
      }),
    );
  });
});

describe('video attribution', () => {
  const path = '/behance-tag-generator';
  const source = 'video/substack/bakery26-en';
  const result = 'tag-generator/result/description';
  it.each([
    source,
    'video/x/bakery26-ru',
    'video/youtube/profile',
    'video/dsgners/bakery26',
    'video/rutube/ref',
  ])('accepts %s', (key) => {
    for (const metric of [
      'entry',
      result,
      'tag-generator/copy/example',
      'tag-generator/copy_request/manual',
    ]) {
      expect(bucket({ path, source: key, metric }).source).toBe(key);
    }
  });
  it.each([
    { path: '/help' },
    { metric: 'reload' },
    { metric: 'tag-generator/copy' },
    { metric: 'tag-generator/result/private' },
    { source: 'video/substack/profile' },
    { source: 'video/test/bakery26-en' },
    { source: source + '/' },
    { source: 'video/x/private' },
    { text: 'test' },
  ])('rejects invalid pair %#', (extra) => {
    expect(() => bucket({ path, source, metric: 'entry', ...extra })).toThrow(
      BadRequestException,
    );
  });
  it('projects the same counts once and merges old and new action rows', async () => {
    const now = new Date('2026-12-26T14:00:00Z');
    const rows = [
      ['entry', source],
      ['entry', 'video/substack/bakery26-ru'],
      [result, source],
      [result, '-'],
    ].map(([metric, key]) => ({
      day: now,
      path,
      metric: 'i/' + metric,
      source: key,
      count: 1,
    }));
    const data = await publicReport(
      {
        publicDailyCount: { findMany: jest.fn().mockResolvedValue(rows) },
      } as unknown as PrismaService,
      now,
    );
    expect(data.rows.map((r) => [r.metric, r.source, r.count])).toEqual([
      ['entry', 'substack', 2],
      [result, '-', 2],
    ]);
    expect(data.videoRows.map((r) => r.count)).toEqual([1, 1, 1]);
  });
  it.each([
    { 'sec-purpose': 'prefetch;prerender' },
    { 'user-agent': 'Mozilla/5.0 LinkPreview' },
  ])('ignores previews %#', async (extra) => {
    const write = jest.fn();
    await new PublicCountsController({
      $executeRaw: write,
    } as unknown as PrismaService).count(
      { path, source, metric: 'entry' },
      { ...browser, ...extra },
    );
    expect(write).not.toHaveBeenCalled();
  });
});

describe('interaction-only reports', () => {
  it('isolates old YouTube openings and legacy actions on the very same day', async () => {
    const now = new Date('2026-12-26T17:55:32Z');
    const page = {
      day: now,
      path: '/behance-tag-generator',
      source: 'video/youtube/bakery26-ru',
      metric: 'entry',
      count: 2,
    };
    const data = [
      page,
      { ...page, source: 'video/youtube/bakery26-en' },
      {
        ...page,
        source: '-',
        metric: 'tag-generator/result/description',
        count: 1,
      },
      { ...page, metric: 'i/entry', count: 1 },
      { ...page, metric: 'i/tag-generator/copy/description', count: 1 },
    ];
    const report = await publicReport(
      {
        publicDailyCount: { findMany: jest.fn().mockResolvedValue(data) },
      } as unknown as PrismaService,
      now,
    );
    expect(report.rows.map((r) => [r.metric, r.source, r.count])).toEqual([
      ['entry', 'youtube', 1],
      ['tag-generator/copy/description', '-', 1],
    ]);
    expect(report.videoRows.map((r) => r.count)).toEqual([1, 1]);
    expect(report.archive.rows.find((r) => r.metric === 'entry')?.count).toBe(
      4,
    );
    expect(report.archive.videoRows.map((r) => r.count)).toEqual([2, 2]);
  });
  it('marks only the interaction protocol and still blocks previews, probes, invalid payloads and QA', async () => {
    const write = jest.fn();
    const ctl = new PublicCountsController({
      $executeRaw: write,
    } as unknown as PrismaService);
    const active = { ...browser, 'x-beranked-interaction': '1' };
    for (const extra of [
      { 'x-beranked-qa': '1' },
      { purpose: 'prefetch' },
      { 'user-agent': 'Mozilla/5.0 LinkPreview' },
      { 'x-beranked-interaction': '0' },
      { 'user-agent': 'Mozilla/5.0 Googlebot/2.1' },
    ])
      await ctl.count(base, { ...active, ...extra });
    await expect(
      ctl.count({ ...base, metric: 'i/entry' }, browser),
    ).rejects.toThrow(BadRequestException);
    expect(write).not.toHaveBeenCalled();
    await ctl.count(base, browser);
    await ctl.count(base, active);
    expect(write.mock.calls.map((args: unknown[]) => args[4])).toEqual([
      'entry',
      'i/entry',
    ]);
  });
});
