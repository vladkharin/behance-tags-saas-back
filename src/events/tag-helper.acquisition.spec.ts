import { summarizeAcquisition, type AcquisitionEvent } from './acquisition';
import { summarizeInteractions } from './interactions';
import { TAG_HELPER_EVENTS, TAG_HELPER_PATH } from './tag-helper';
const now = new Date('2026-12-10T18:00:00Z');
const since = new Date(now.getTime() - 30 * 86400000);
const at = (hours: number) => new Date(now.getTime() + hours * 3600000);
const visitorId = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const page = (extra: Partial<AcquisitionEvent> = {}): AcquisitionEvent => ({
  name: 'PAGE_VISIT',
  source: 'google',
  landingPath: '/tags/ui-ux-design',
  visitorId,
  createdAt: at(-10),
  attributionKind: 'observed-visit',
  ...extra,
});
const use = (
  action: 'prepare' | 'copy',
  extra: Partial<AcquisitionEvent> = {},
): AcquisitionEvent => ({
  name: TAG_HELPER_EVENTS[action],
  source: 'dsgners',
  landingPath: '/',
  visitorId,
  entityId: TAG_HELPER_PATH,
  createdAt: at(-8),
  attributionKind: 'client-utility',
  ...extra,
});
const report = (
  pages: AcquisitionEvent[],
  events: AcquisitionEvent[],
  internal = new Set<string>(),
) => summarizeAcquisition(pages, [], internal, since, now, events);

describe('Tag helper first-touch usage counts', () => {
  it.each([
    'dprofile',
    'dsgners-case-presentation',
    'dsgners-uiux-query-selection',
  ])(
    'keeps %s utility use in its first-touch cohort without inventing acquisition or conversion stages',
    (source) => {
      const pages = [
        page({ source, landingPath: '/demo' }),
        page({ createdAt: at(-9), source: 'google' }),
      ];
      const events = [
        use('prepare', { source }),
        use('copy', { source }),
        use('copy', { source: 'google', createdAt: at(-7) }),
      ];
      const result = report(pages, events);
      expect(result.groups).toHaveLength(1);
      expect(result.groups[0]).toMatchObject({
        source,
        landingPath: '/demo',
        visitors: 1,
        tagHelperPrepared: 1,
        tagHelperCopied: 1,
        registered: 0,
        firstScan: 0,
        paidUsers: 0,
      });
      expect(report(pages, events, new Set([visitorId])).groups).toEqual([]);
      expect(report([], events).totals.visitors).toBe(0);
    },
  );

  it('counts unique prepare/copy browsers without registration and uses the immutable first source/landing', () => {
    const result = report(
      [
        page(),
        page({ createdAt: at(-9), source: 'dsgners', landingPath: '/' }),
        page({
          visitorId: otherId,
          source: 'yandex',
          landingPath: TAG_HELPER_PATH,
        }),
      ],
      [
        use('prepare'),
        use('prepare', { createdAt: at(-7) }),
        use('copy'),
        use('copy', { createdAt: at(-6) }),
        use('copy', { visitorId: otherId }),
      ],
    );
    expect(result.groups).toHaveLength(2);
    expect(result.groups.find((row) => row.source === 'google')).toMatchObject({
      landingPath: '/tags/ui-ux-design',
      visitors: 1,
      tagHelperPrepared: 1,
      tagHelperCopied: 1,
      registered: 0,
    });
    expect(result.groups.find((row) => row.source === 'yandex')).toMatchObject({
      visitors: 1,
      tagHelperPrepared: 0,
      tagHelperCopied: 1,
    });
    expect(result.totals).toMatchObject({
      visitors: 2,
      tagHelperPrepared: 1,
      tagHelperCopied: 2,
      registered: 0,
      firstScan: 0,
      paidUsers: 0,
    });
    expect(result.trackingSince).toEqual(at(-10));
  });
  it('does not invent a visit for blocked transport, legacy metadata or a late first observation', () => {
    for (const pages of [
      [],
      [page({ attributionKind: null })],
      [page({ createdAt: at(-7) })],
    ])
      expect(report(pages, [use('prepare'), use('copy')]).totals).toMatchObject(
        {
          tagHelperPrepared: 0,
          tagHelperCopied: 0,
        },
      );
    expect(report([], [use('prepare')]).trackingSince).toBeNull();
  });
  it('does not rejuvenate an aged first-touch cohort or a deduped pre-visit action', () => {
    expect(
      report([page({ createdAt: at(-800) }), page()], [use('prepare')]).totals
        .visitors,
    ).toBe(0);
    expect(
      report([page()], [use('copy', { createdAt: at(-11) }), use('copy')])
        .totals.tagHelperCopied,
    ).toBe(0);
  });
  it('applies explicit exclusions and concurrent sticky flags before the denominator and utility counts', () => {
    const events = [use('prepare'), use('copy', { isInternal: true })];
    expect(report([page()], events).groups).toEqual([]);
    expect(
      report([page()], [use('prepare')], new Set([visitorId])).groups,
    ).toEqual([]);
  });
  it('requires fixed event/path/version, a valid bounded context and a nonfuture timestamp', () => {
    for (const extra of [
      { name: 'TAG_HELPER_OTHER' },
      { attributionKind: null },
      { entityId: '/guides/other' },
      { entityId: `${TAG_HELPER_PATH}?private=1` },
      { source: 'free-text' },
      { landingPath: '/?email=private' },
      { visitorId: 'invalid' },
      { createdAt: at(1) },
    ])
      expect(
        report([page()], [use('prepare', extra)]).totals.tagHelperPrepared,
      ).toBe(0);
  });
  it('keeps acquisition stages and CTA projections unchanged when utility events are added', () => {
    const pages = [page()];
    const baseline = report(pages, []);
    const updated = report(pages, [use('prepare'), use('copy')]);
    for (const key of [
      'visitors',
      'registered',
      'emailVerified',
      'projectAdded',
      'firstScan',
      'paidUsers',
      'paidAfterFirstScan',
    ] as const)
      expect(updated.totals[key]).toBe(baseline.totals[key]);
    expect(
      summarizeInteractions(
        [use('prepare'), use('copy')],
        [],
        new Set(),
        since,
        now,
      ).rows,
    ).toEqual([]);
  });
});
