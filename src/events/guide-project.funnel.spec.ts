import {
  summarizeAcquisition,
  type AcquisitionEvent,
  type AcquisitionUser,
} from './acquisition';
import {
  GUIDE_PROJECT_SUBMIT_PATHS,
  summarizeInteractions,
  validCtaPlacement,
} from './interactions';

const now = new Date('2026-12-12T12:00:00Z');
const since = new Date('2026-11-12T12:00:00Z');
const at = (hours: number) => new Date(now.getTime() + hours * 3600000);
const visitorId = '11111111-1111-4111-8111-111111111111';
const path = GUIDE_PROJECT_SUBMIT_PATHS.guide_tags_project_submit;
const click: AcquisitionEvent = {
  name: 'CTA_CLICK',
  visitorId,
  entityId: `${path}#guide_tags_project_submit`,
  source: 'dsgners',
  landingPath: '/guides/case',
  attributionKind: 'client-click',
  createdAt: at(-54),
};
const event = (
  name: string,
  hours: number,
  entityId = 'own-project',
  source = 'server',
): AcquisitionEvent => ({ name, createdAt: at(hours), entityId, source });
function user(extra: AcquisitionEvent[] = []): AcquisitionUser {
  return {
    id: 'account',
    createdAt: at(-53),
    productEvents: [
      {
        ...event('REGISTERED', -53, 'account', 'google'),
        visitorId,
        landingPath: '/guides/case',
        attributionKind: 'observed-visit',
      },
      ...extra,
    ],
  };
}
const activation = () => [
  event('EMAIL_VERIFIED', -52),
  event('PROJECT_ADDED', -51),
  event('SCAN_COMPLETED', -50, 'own-project', 'scheduled'),
];
const summarize = (
  account: AcquisitionUser,
  observations = [click],
  internal = new Set<string>(),
) => summarizeInteractions(observations, [account], internal, since, now);

describe('Guide project-submit conversion cohort', () => {
  it('only accepts each fixed submit ID on its own guide', () => {
    for (const [cta, ownPath] of Object.entries(GUIDE_PROJECT_SUBMIT_PATHS)) {
      expect(validCtaPlacement(ownPath, cta)).toBe(true);
      for (const otherPath of [
        '/',
        '/demo',
        '/guides/case',
        `${ownPath}?url=x`,
      ])
        expect(validCtaPlacement(otherPath, cta)).toBe(false);
      for (const [otherCta, otherPath] of Object.entries(
        GUIDE_PROJECT_SUBMIT_PATHS,
      ))
        if (otherCta !== cta)
          expect(validCtaPlacement(otherPath, cta)).toBe(false);
    }
  });

  it('joins the same first account through ordered milestones and preserves first-touch source', () => {
    const account = user([
      ...activation(),
      event('SCAN_COMPLETED', -30, 'own-project', 'scheduled'),
      event('REPORT_VIEWED', -49, 'own-project', 'client'),
      event('REPORT_VIEWED', -25, 'own-project', 'client'),
      event('PAYMENT_COMPLETED', -24, 'order', 'robokassa-live'),
      event('PAYMENT_COMPLETED', -23, 'other-order', 'lava'),
    ]);
    const report = summarize(account, [
      click,
      { ...click, createdAt: at(-52) },
    ]);
    expect(report).toMatchObject({
      model: 'unique-browser-cta',
      milestoneModel: 'verified-own-project-v1',
      cohort: 'first-cta-per-browser-path',
      since,
      until: now,
      returnDefinition: 'same-project-later-utc-day',
      rows: [
        {
          path,
          cta: 'guide_tags_project_submit',
          visitors: 1,
          registered: 1,
          verified: 1,
          projectAdded: 1,
          firstScan: 1,
          reportViewed: 1,
          returnedToReport: 1,
          paid: 1,
          paidAfterFirstScan: 1,
          visitToRegistrationPct: 100,
          registrationToFirstScanPct: 100,
          firstScanToPaymentPct: 100,
          reportToReturnPct: 100,
        },
      ],
    });
    const page: AcquisitionEvent = {
      name: 'PAGE_VISIT',
      visitorId,
      source: 'google',
      entityId: '/guides/case',
      landingPath: '/guides/case',
      attributionKind: 'observed-visit',
      createdAt: at(-55),
    };
    const acquisition = summarizeAcquisition(
      [page],
      [account],
      new Set(),
      since,
      now,
      [click],
    );
    expect(acquisition.groups).toHaveLength(1);
    expect(acquisition.groups[0]).toMatchObject({
      source: 'google',
      landingPath: '/guides/case',
      visitors: 1,
      registered: 1,
      firstScan: 1,
    });
  });

  it('requires verification before adding and a successful scan of that own project', () => {
    for (const milestones of [
      [event('PROJECT_ADDED', -51), event('SCAN_COMPLETED', -50)],
      [
        event('PROJECT_ADDED', -52),
        event('EMAIL_VERIFIED', -51),
        event('SCAN_COMPLETED', -50),
      ],
      [
        event('EMAIL_VERIFIED', -52),
        event('PROJECT_ADDED', -51),
        event('SCAN_FAILED', -50),
      ],
      [
        event('EMAIL_VERIFIED', -52),
        event('PROJECT_ADDED', -51),
        event('SCAN_COMPLETED', -50, 'other-project'),
      ],
      [
        event('EMAIL_VERIFIED', -52),
        event('SCAN_COMPLETED', -51),
        event('PROJECT_ADDED', -50),
      ],
    ]) {
      expect(summarize(user(milestones)).rows[0]).toMatchObject({
        registered: 1,
        firstScan: 0,
        reportViewed: 0,
        returnedToReport: 0,
        firstScanToPaymentPct: null,
        reportToReturnPct: null,
      });
    }
  });

  it('counts explicit client returns on a later UTC day, never repeated scans or unrelated reports', () => {
    for (const views of [
      [event('SCAN_COMPLETED', -25, 'own-project', 'scheduled')],
      [
        event('REPORT_VIEWED', -49, 'own-project', 'client'),
        event('REPORT_VIEWED', -48, 'own-project', 'client'),
      ],
      [
        event('REPORT_VIEWED', -49, 'own-project', 'client'),
        event('REPORT_VIEWED', -25, 'other-project', 'client'),
      ],
      [
        event('REPORT_VIEWED', -49, 'own-project', 'scheduled'),
        event('REPORT_VIEWED', -25, 'own-project', 'scheduled'),
      ],
      [
        event('REPORT_VIEWED', -51, 'own-project', 'client'),
        event('REPORT_VIEWED', -25, 'own-project', 'client'),
      ],
    ]) {
      expect(
        summarize(user([...activation(), ...views])).rows[0].returnedToReport,
      ).toBe(0);
    }
    // Calendar-day return is intentionally explicit, not a claim of 24h retention.
    expect(
      summarize(
        user([
          ...activation(),
          event('REPORT_VIEWED', -36.1, 'own-project', 'client'),
          event('REPORT_VIEWED', -35.9, 'own-project', 'client'),
        ]),
      ).rows[0].returnedToReport,
    ).toBe(1);
  });

  it('separates live payment before activation from payment after the first scan', () => {
    const before = summarize(
      user([
        ...activation(),
        event('PAYMENT_COMPLETED', -51.5, 'order', 'robokassa-live'),
        event('PAYMENT_COMPLETED', -25, 'order-test', 'robokassa-test'),
        event('PAYMENT_COMPLETED', -25, 'order-unknown', 'server'),
        event('PAYMENT_COMPLETED', 1, 'future-order', 'lava'),
      ]),
    ).rows[0];
    expect(before).toMatchObject({
      paid: 1,
      paidAfterFirstScan: 0,
      firstScanToPaymentPct: 0,
    });
    expect(
      summarize(user([event('PAYMENT_COMPLETED', -54, 'old-order', 'lava')]))
        .rows[0].paid,
    ).toBe(0);
  });

  it('has null rates without the relevant denominator and excludes internal browsers without rewriting data', () => {
    const account = user();
    const laterAccount = { ...account, createdAt: at(-55) };
    expect(summarize(laterAccount).rows[0]).toMatchObject({
      visitors: 1,
      registered: 0,
      visitToRegistrationPct: 0,
      registrationToFirstScanPct: null,
      firstScanToPaymentPct: null,
      reportToReturnPct: null,
    });
    const observations = [
      click,
      { ...click, entityId: '/#landing_demo', isInternal: true },
    ];
    const before = JSON.stringify(observations);
    expect(summarize(account, observations).rows).toEqual([]);
    expect(JSON.stringify(observations)).toBe(before);
    expect(summarize(account, [click], new Set([visitorId])).rows).toEqual([]);
    account.productEvents[0].isInternal = true;
    expect(summarize(account).rows).toEqual([]);
  });

  it('uses the first submit cohort window and bounds every milestone at the as-of time', () => {
    expect(
      summarize(user(activation()), [{ ...click, createdAt: at(1) }]).rows,
    ).toEqual([]);
    expect(
      summarize(user(activation()), [
        { ...click, createdAt: new Date(since.getTime() - 1) },
        click,
      ]).rows,
    ).toEqual([]);
    const future = summarize(
      user([
        event('EMAIL_VERIFIED', 1),
        event('PROJECT_ADDED', 2),
        event('SCAN_COMPLETED', 3),
        event('REPORT_VIEWED', 4, 'own-project', 'client'),
        event('PAYMENT_COMPLETED', 5, 'order', 'lava'),
      ]),
    ).rows[0];
    expect(future).toMatchObject({
      visitors: 1,
      registered: 1,
      verified: 0,
      projectAdded: 0,
      firstScan: 0,
      reportViewed: 0,
      returnedToReport: 0,
      paid: 0,
    });
    expect(
      summarize(
        user([
          ...activation(),
          event('REPORT_VIEWED', -25, 'own-project', 'client'),
          event('REPORT_VIEWED', 1, 'own-project', 'client'),
        ]),
      ).rows[0],
    ).toMatchObject({ reportViewed: 1, returnedToReport: 0 });
  });
});
