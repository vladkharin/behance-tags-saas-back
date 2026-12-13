import {
  cleanLanding,
  summarizeAcquisition,
  type AcquisitionEvent,
  type AcquisitionUser,
} from './acquisition';
const now = new Date('2026-12-08T12:00:00Z');
const since = new Date('2026-11-08T12:00:00Z');
const at = (hours: number) => new Date(now.getTime() + hours * 3600000);
const uuid = '11111111-1111-4111-8111-111111111111';
const page = (overrides: Partial<AcquisitionEvent> = {}): AcquisitionEvent => ({
  name: 'PAGE_VISIT',
  createdAt: at(-10),
  visitorId: uuid,
  source: 'google',
  landingPath: '/guides/case',
  entityId: '/guides/case',
  attributionKind: 'observed-visit',
  ...overrides,
});
const event = (
  name: string,
  hours: number,
  extra: Partial<AcquisitionEvent> = {},
): AcquisitionEvent => ({
  name,
  createdAt: at(hours),
  source: 'server',
  ...extra,
});
const registration = () =>
  event('REGISTERED', -9, {
    visitorId: uuid,
    source: 'google',
    landingPath: '/guides/case',
    attributionKind: 'observed-visit',
  });
const user = (events: AcquisitionEvent[], id = 'account'): AcquisitionUser => ({
  id,
  createdAt: at(-9),
  productEvents: events,
});
const summary = (
  pages: AcquisitionEvent[],
  users: AcquisitionUser[],
  internal = new Set<string>(),
) => summarizeAcquisition(pages, users, internal, since, now);

describe('First-touch acquisition cohorts', () => {
  it.each([
    ['dsgners', 'robokassa-live'],
    ['dsgners', 'lava'],
    ['dsgners-case-presentation', 'robokassa-live'],
    ['dsgners-uiux-query-selection', 'robokassa-live'],
    ['behance', 'robokassa-live'],
    ['dprofile', 'robokassa-live'],
    ['dprofile', 'lava'],
  ])(
    'retains a %s first touch through ordered server milestones and a %s confirmation',
    (source, paymentSource) => {
      const observed = page({ source, landingPath: '/' });
      const registered = {
        ...registration(),
        source,
        landingPath: '/',
      };
      const account = user([
        registered,
        event('EMAIL_VERIFIED', -8),
        event('PROJECT_ADDED', -7, { entityId: 'own-project' }),
        event('SCAN_FAILED', -6.5, { entityId: 'own-project' }),
        event('SCAN_COMPLETED', -6, { entityId: 'other-project' }),
        event('SCAN_COMPLETED', -5, { entityId: 'own-project' }),
        event('SCAN_COMPLETED', -4, { entityId: 'own-project' }),
        event('PAYMENT_COMPLETED', -3, { source: paymentSource }),
        event('PAYMENT_COMPLETED', -2, { source: paymentSource }),
      ]);
      const result = summary(
        [observed, page({ createdAt: at(-8), source: 'google' })],
        [account],
      );
      expect(result.groups).toEqual([
        {
          source,
          landingPath: '/',
          visitors: 1,
          tagHelperPrepared: 0,
          tagHelperCopied: 0,
          registered: 1,
          emailVerified: 1,
          projectAdded: 1,
          firstScan: 1,
          paidUsers: 1,
          paidAfterFirstScan: 1,
          visitToRegistrationPct: 100,
          registrationToFirstScanPct: 100,
          firstScanToPaymentPct: 100,
        },
      ]);
      expect(result.totals).toMatchObject({
        visitors: 1,
        registered: 1,
        firstScan: 1,
        paidUsers: 1,
        paidAfterFirstScan: 1,
      });
      expect(summary([observed], [account], new Set([uuid])).groups).toEqual(
        [],
      );
      const testOnly = user([
        ...account.productEvents.filter((e) => e.name !== 'PAYMENT_COMPLETED'),
        event('PAYMENT_COMPLETED', -3, { source: 'robokassa-test' }),
      ]);
      expect(summary([observed], [testOnly]).totals).toMatchObject({
        firstScan: 1,
        paidUsers: 0,
        paidAfterFirstScan: 0,
      });
    },
  );
  it.each([
    'dsgners',
    'dsgners-case-presentation',
    'dsgners-uiux-query-selection',
    'behance',
    'dprofile',
  ])(
    'does not reattribute an existing google first touch to a later %s visit',
    (source) => {
      const result = summary(
        [page(), page({ createdAt: at(-8), source })],
        [user([registration()])],
      );
      expect(result.groups).toHaveLength(1);
      expect(result.groups[0]).toMatchObject({
        source: 'google',
        visitors: 1,
        registered: 1,
      });
    },
  );
  it('deduplicates pageviews and milestones; counts paid-before-scan independently', () => {
    const result = summary(
      [
        page(),
        page({
          createdAt: at(-8),
          source: 'referral',
          landingPath: '/plans',
          entityId: '/plans',
        }),
      ],
      [
        user([
          registration(),
          event('EMAIL_VERIFIED', -8),
          event('PAYMENT_COMPLETED', -7, { source: 'robokassa-live' }),
          event('PROJECT_ADDED', -6, { entityId: 'p1' }),
          event('SCAN_COMPLETED', -5, { entityId: 'p1', source: 'scheduled' }),
          event('SCAN_COMPLETED', -4, { entityId: 'p1', source: 'user' }),
        ]),
      ],
    );
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({
      source: 'google',
      landingPath: '/guides/case',
      visitors: 1,
      registered: 1,
      emailVerified: 1,
      projectAdded: 1,
      firstScan: 1,
      paidUsers: 1,
      paidAfterFirstScan: 0,
      visitToRegistrationPct: 100,
      firstScanToPaymentPct: 0,
    });
  });
  it('counts a confirmed payment after a successful scan, excluding test/unknown sources', () => {
    const base = [
      registration(),
      event('EMAIL_VERIFIED', -8),
      event('PROJECT_ADDED', -7, { entityId: 'p1' }),
      event('SCAN_COMPLETED', -6, { entityId: 'p1' }),
    ];
    for (const source of ['robokassa-test', 'server', 'unknown'])
      expect(
        summary(
          [page()],
          [user([...base, event('PAYMENT_COMPLETED', -5, { source })])],
        ).totals.paidUsers,
      ).toBe(0);
    for (const source of ['robokassa-live', 'lava'])
      expect(
        summary(
          [page()],
          [user([...base, event('PAYMENT_COMPLETED', -5, { source })])],
        ).totals,
      ).toMatchObject({ paidUsers: 1, paidAfterFirstScan: 1 });
  });
  it('does not turn a late repeat pageview into a new first touch', () => {
    const result = summary(
      [page({ createdAt: at(-800) }), page()],
      [user([registration()])],
    );
    expect(result.totals.visitors).toBe(0);
    expect(result.totals.registered).toBe(0);
    expect(result.unattributedRegistrations).toBe(1); // Original first touch is over 30 days before signup.
  });
  it('keeps already-attributed older visitor cohorts separate from truly unattributed users', () => {
    const first = page({ createdAt: at(-725) });
    const account = user([registration()]);
    account.createdAt = at(-10);
    account.productEvents[0].createdAt = at(-10);
    const result = summary([first], [account]);
    expect(result.totals.visitors).toBe(0);
    expect(result.unattributedRegistrations).toBe(0);
    expect(result.attributedRegistrationsOutsideCohort).toBe(1);
  });
  it('leaves legacy, client-declared and missing observations unattributed', () => {
    for (const kind of [null, 'client-declared', 'unknown']) {
      const reg = { ...registration(), attributionKind: kind };
      expect(
        summary([page({ attributionKind: null })], [user([reg])]).totals
          .registered,
      ).toBe(0);
      expect(summary([], [user([reg])]).unattributedRegistrations).toBe(1);
    }
    expect(
      summary([page({ createdAt: at(-8) })], [user([registration()])]).totals
        .registered,
    ).toBe(0);
  });
  it('excludes sticky internal visitors from the denominator as well as accounts', () => {
    const result = summary([page()], [], new Set([uuid]));
    expect(result.totals).toMatchObject({
      visitors: 0,
      registered: 0,
      visitToRegistrationPct: null,
    });
    expect(result.internalExcludedVisitors).toBe(1);
  });
  it('defensively prevents two accounts from converting one visitor twice', () => {
    const result = summary(
      [page()],
      [user([registration()], 'a'), user([registration()], 'b')],
    );
    expect(result.totals).toMatchObject({
      visitors: 1,
      registered: 1,
      visitToRegistrationPct: 100,
    });
    expect(result.unattributedRegistrations).toBe(1);
  });
  it('does not borrow a scan from another project or an earlier stage', () => {
    const result = summary(
      [page()],
      [
        user([
          registration(),
          event('PROJECT_ADDED', -8, { entityId: 'early' }),
          event('EMAIL_VERIFIED', -7),
          event('PROJECT_ADDED', -6, { entityId: 'p1' }),
          event('SCAN_COMPLETED', -5, { entityId: 'other' }),
        ]),
      ],
    );
    expect(result.totals).toMatchObject({
      registered: 1,
      emailVerified: 1,
      projectAdded: 1,
      firstScan: 0,
    });
  });
  it('never accepts query strings, emails or full referrer URLs as landing paths', () => {
    for (const value of [
      '/auth?email=private@example.test',
      '/guides/test#fragment',
      'https://google.com/search?q=private',
      '/admin/users',
      '/guides/private%40example.test',
    ])
      expect(cleanLanding(value)).toBeNull();
    expect(cleanLanding('/guides/case')).toBe('/guides/case');
  });
});
