import {
  summarizeAcquisition,
  type AcquisitionEvent,
  type AcquisitionUser,
} from './acquisition';
import {
  parseCtaEntity,
  summarizeInteractions,
  validCtaPlacement,
} from './interactions';
const now = new Date('2026-12-08T12:00:00Z');
const since = new Date(now.getTime() - 30 * 86400000);
const at = (hours: number) => new Date(now.getTime() + hours * 3600000);
const visitor = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const click = (extra: Partial<AcquisitionEvent> = {}): AcquisitionEvent => ({
  name: 'CTA_CLICK',
  createdAt: at(-10),
  visitorId: visitor,
  entityId: '/guides/case#guide_register',
  source: 'google',
  landingPath: '/guides/case',
  attributionKind: 'client-click',
  ...extra,
});
const milestone = (
  name: string,
  hours: number,
  extra: Partial<AcquisitionEvent> = {},
): AcquisitionEvent => ({
  name,
  createdAt: at(hours),
  source: 'server',
  ...extra,
});
const account = (
  extraEvents: AcquisitionEvent[] = [],
  id = 'account',
): AcquisitionUser => ({
  id,
  createdAt: at(-9),
  productEvents: [
    milestone('REGISTERED', -9, {
      visitorId: visitor,
      source: 'google',
      landingPath: '/guides/case',
      attributionKind: 'client-declared',
    }),
    ...extraEvents,
  ],
});
const afterRegistration = [
  milestone('EMAIL_VERIFIED', -8.5),
  milestone('PROJECT_ADDED', -8, { entityId: 'own-project' }),
  milestone('SCAN_COMPLETED', -7, {
    entityId: 'own-project',
    source: 'scheduled',
  }),
];
const report = (
  events: AcquisitionEvent[],
  users: AcquisitionUser[],
  internal = new Set<string>(),
) => summarizeInteractions(events, users, internal, since, now);

describe('Unique-browser CTA interactions', () => {
  it('restricts the generator shortcut to the tag guide', () => {
    const cta = 'guide_tags_generator';
    expect(
      validCtaPlacement('/guides/kak-pravilno-podbirat-tegi-na-behance', cta),
    ).toBe(true);
    for (const path of [
      '/guides/other',
      '/',
      '/behance-tag-generator',
      '/guides/kak-pravilno-podbirat-tegi-na-behance?qa=1',
    ])
      expect(validCtaPlacement(path, cta)).toBe(false);
  });

  it('counts generator registrations once per browser and excludes internal traffic', () => {
    const path = '/behance-tag-generator';
    const cta = 'generator_register';
    const clicks = [
      click({ entityId: `${path}#${cta}` }),
      click({ entityId: `${path}#${cta}`, createdAt: at(-9.5) }),
    ];
    const users = [account(afterRegistration)];
    expect(report(clicks, users).rows).toMatchObject([
      { path, cta, visitors: 1, registered: 1, firstScan: 1 },
    ]);
    expect(report(clicks, users, new Set([visitor])).rows).toEqual([]);
  });

  it('joins demo own-project intent through verification and explicit project activation while retaining acquisition', () => {
    const accountWithScan = account(afterRegistration);
    const ownClick = click({
      entityId: '/demo#demo_project_submit',
      source: 'behance',
      landingPath: '/demo',
    });
    const result = report(
      [ownClick, { ...ownClick, createdAt: at(-9.5) }],
      [accountWithScan],
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      cta: 'demo_project_submit',
      path: '/demo',
      visitors: 1,
      registered: 1,
      verified: 1,
      projectAdded: 1,
      firstScan: 1,
    });
    expect(accountWithScan.productEvents[0].source).toBe('google');
    for (const path of ['/', '/auth', '/guides/case', '/demo?url=x', '/demo#x'])
      expect(validCtaPlacement(path, 'demo_project_submit')).toBe(false);
    expect(validCtaPlacement('/demo', 'demo_project_submit')).toBe(true);
    expect(validCtaPlacement('/demo', 'demo_register')).toBe(true);
  });

  it.each(['dsgners', 'behance', 'dprofile'])(
    'accepts %s CTA context without creating acquisition observations',
    (source) => {
      const clicks = [click({ source })];
      const accountWithScan = account(afterRegistration);
      accountWithScan.productEvents[0].source = source;
      expect(report(clicks, [accountWithScan]).rows[0]).toMatchObject({
        visitors: 1,
        registered: 1,
        firstScan: 1,
      });
      expect(
        summarizeAcquisition(clicks, [accountWithScan], new Set(), since, now)
          .totals.visitors,
      ).toBe(0);
    },
  );
  it('deduplicates browsers and repeated scans; links only recorded CTA clicks', () => {
    const result = report(
      [click(), click({ createdAt: at(-9.5) })],
      [
        account([
          ...afterRegistration,
          milestone('SCAN_COMPLETED', -6, { entityId: 'own-project' }),
        ]),
      ],
    );
    expect(result).toMatchObject({
      model: 'unique-browser-cta',
      trackingSince: at(-10),
      rows: [
        {
          cta: 'guide_register',
          path: '/guides/case',
          visitors: 1,
          registered: 1,
          firstScan: 1,
          verified: 1,
          projectAdded: 1,
          reportViewed: 0,
          returnedToReport: 0,
          paid: 0,
          paidAfterFirstScan: 0,
          visitToRegistrationPct: 100,
          registrationToFirstScanPct: 100,
          firstScanToPaymentPct: 0,
          reportToReturnPct: null,
        },
      ],
    });
  });
  it('does not count an existing account or a late registration record as a new post-click registration', () => {
    const old = account(afterRegistration);
    old.createdAt = at(-11);
    old.productEvents[0].createdAt = at(-11);
    expect(report([click()], [old]).rows[0]).toMatchObject({
      visitors: 1,
      registered: 0,
      firstScan: 0,
    });
    old.productEvents[0].createdAt = at(-9);
    expect(report([click()], [old]).rows[0].registered).toBe(0);
  });
  it('requires a successful scan of this account’s own added project after registration', () => {
    const a = account([
      milestone('PROJECT_ADDED', -8, { entityId: 'own-project' }),
      milestone('SCAN_COMPLETED', -7, { entityId: 'foreign-project' }),
    ]);
    const b = account(
      [
        milestone('PROJECT_ADDED', -8, { entityId: 'own-project' }),
        milestone('SCAN_COMPLETED', -7, { entityId: 'own-project' }),
      ],
      'foreign-account',
    );
    b.productEvents[0].visitorId = other;
    expect(report([click()], [a, b]).rows[0]).toMatchObject({
      registered: 1,
      firstScan: 0,
    });
    const outOfOrder = account([
      milestone('SCAN_COMPLETED', -9.5, { entityId: 'own-project' }),
      milestone('PROJECT_ADDED', -8, { entityId: 'own-project' }),
    ]);
    expect(report([click()], [outOfOrder]).rows[0].firstScan).toBe(0);
  });
  it('does not create or alter the first-visit acquisition cohort', () => {
    const clicks = [click()];
    const users = [account(afterRegistration)];
    expect(report(clicks, users).rows[0].firstScan).toBe(1);
    const acquisition = summarizeAcquisition(
      clicks,
      users,
      new Set(),
      since,
      now,
    );
    expect(acquisition.totals.visitors).toBe(0);
    expect(acquisition.totals.registered).toBe(0);
    expect(acquisition.unattributedRegistrations).toBe(1);
  });
  it('excludes the entire visitor when a concurrent different event is marked internal', () => {
    const events = [
      click(),
      click({
        createdAt: at(-9.5),
        entityId: '/#landing_demo',
        isInternal: true,
      }),
    ];
    expect(report(events, [account(afterRegistration)]).rows).toEqual([]);
    expect(
      report([click()], [account(afterRegistration)], new Set([visitor])).rows,
    ).toEqual([]);
  });
  it('does not rejuvenate a deduped click after its original cohort ages outside the window', () => {
    const result = report(
      [click({ createdAt: at(-800) }), click()],
      [account(afterRegistration)],
    );
    expect(result.rows).toEqual([]);
    expect(result.trackingSince).toEqual(at(-800));
  });
  it('allows overlapping CTA rows without pretending they are distinct people', () => {
    const result = report(
      [
        click({ entityId: '/#landing_demo' }),
        click({ createdAt: at(-9.5), entityId: '/demo#demo_register' }),
      ],
      [account(afterRegistration)],
    );
    expect(result.rows).toHaveLength(2);
    for (const row of result.rows)
      expect(row).toMatchObject({ visitors: 1, registered: 1, firstScan: 1 });
  });
  it('keeps the first visitor account claim, without borrowing a later account’s scan', () => {
    const a = account([], 'a');
    const b = account(afterRegistration, 'b');
    b.createdAt = at(-8.5);
    b.productEvents[0].createdAt = at(-8.5);
    expect(report([click()], [a, b]).rows[0]).toMatchObject({
      visitors: 1,
      registered: 1,
      firstScan: 0,
    });
  });
  it('rejects unknown entities, invalid placements and unversioned events', () => {
    for (const entity of [
      '/guides/case?email=a@b.test#guide_register',
      '/#free_text',
      '/#demo_register',
      '/admin#landing_register',
      '/guides/case#guide_register#extra',
    ])
      expect(parseCtaEntity(entity)).toBeNull();
    expect(validCtaPlacement('/', 'landing_register')).toBe(true);
    expect(validCtaPlacement('/', 'landing_project_submit')).toBe(true);
    expect(validCtaPlacement('/demo', 'landing_project_submit')).toBe(false);
    expect(validCtaPlacement('/demo', 'demo_register')).toBe(true);
    expect(
      report(
        [click({ attributionKind: null }), click({ name: 'PAGE_VISIT' })],
        [],
      ).rows,
    ).toEqual([]);
  });
});

it('only accepts comparison actions from the homepage without user text', () => {
  for (const id of [
    'landing_compare',
    'landing_list_saved',
    'landing_list_plans',
  ]) {
    expect(parseCtaEntity('/#' + id)).toEqual({ path: '/', cta: id });
    expect(parseCtaEntity('/demo#' + id)).toBeNull();
    expect(parseCtaEntity('/#' + id + '#private')).toBeNull();
  }
});
