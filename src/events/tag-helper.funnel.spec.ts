import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { EventsService } from './events.service';
import { TAG_HELPER_EVENTS, TAG_HELPER_PATH } from './tag-helper';

const ids = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333',
  '44444444-4444-4444-8444-444444444444',
];
const at = (hours: number) => new Date(Date.now() + hours * 3600000);
describe('Read-only admin tag helper projection', () => {
  it('fetches fixed utility events, excludes QA/admin/sticky visitors and preserves CTA and registration stages', async () => {
    const registrations = ids.slice(0, 3).map((visitorId, index) => ({
      name: 'REGISTERED',
      visitorId,
      userId: `account-${index}`,
      createdAt: at(-8),
      source: 'google',
      landingPath: '/',
      trafficClass: 'browser',
      attributionKind: 'observed-visit',
    }));
    const users = registrations.map((registration, index) => ({
      id: registration.userId,
      email: ['qa@example.test', 'admin@example.test', 'reader@example.test'][
        index
      ],
      createdAt: registration.createdAt,
      productEvents: [registration],
    }));
    const pages = ids.map((visitorId) => ({
      name: 'PAGE_VISIT',
      visitorId,
      createdAt: at(-10),
      source: 'google',
      entityId: '/',
      landingPath: '/',
      trafficClass: 'browser',
      attributionKind: 'observed-visit',
    }));
    const utility = ids.flatMap((visitorId) =>
      ['prepare', 'copy'].map((action) => ({
        name: TAG_HELPER_EVENTS[action as keyof typeof TAG_HELPER_EVENTS],
        visitorId,
        entityId: TAG_HELPER_PATH,
        createdAt: at(-9),
        source: 'google',
        landingPath: '/',
        trafficClass: 'browser',
        attributionKind: 'client-utility',
      })),
    );
    type Query = { where: { OR: { name?: string }[] } };
    const productEvent = {
      findMany: jest.fn<Promise<unknown[]>, [Query]>().mockResolvedValue([
        ...pages,
        ...registrations,
        ...utility,
        { ...utility[6], isInternal: true },
        {
          name: 'CTA_CLICK',
          visitorId: ids[2],
          entityId: '/#landing_demo',
          createdAt: at(-9.5),
          source: 'google',
          landingPath: '/',
          trafficClass: 'browser',
          attributionKind: 'client-click',
        },
      ]),
      findFirst: jest.fn().mockResolvedValue({ createdAt: at(-10) }),
      createMany: jest.fn(),
      updateMany: jest.fn(),
    };
    const tx = {
      user: { findMany: jest.fn().mockResolvedValue(users) },
      productEvent,
      $executeRawUnsafe: jest.fn().mockResolvedValue(0),
    };
    const transaction = jest.fn(
      (callback: (value: typeof tx) => Promise<unknown>) => callback(tx),
    );
    const service = new EventsService(
      { $transaction: transaction } as unknown as PrismaService,
      new ConfigService({
        ANALYTICS_EXCLUDED_EMAILS: 'QA@example.test',
        ADMIN_EMAILS: 'ADMIN@example.test',
      }),
    );
    const result = await service.funnel();
    expect(result.acquisition.totals).toMatchObject({
      visitors: 1,
      tagHelperPrepared: 1,
      tagHelperCopied: 1,
      registered: 1,
      firstScan: 0,
    });
    expect(result.acquisition.groups[0]).toMatchObject({
      source: 'google',
      landingPath: '/',
      tagHelperPrepared: 1,
      tagHelperCopied: 1,
    });
    expect(result.acquisition.internalExcludedUsers).toBe(2);
    expect(result.acquisition.internalExcludedVisitors).toBe(3);
    expect(result.traffic).toEqual([{ source: 'google', sessions: 1 }]);
    expect(result.stages.map((stage) => stage.users)).toEqual([1, 0, 0, 0, 0]);
    expect(result.interactions.rows).toEqual([
      {
        path: '/',
        cta: 'landing_demo',
        visitors: 1,
        registered: 1,
        firstScan: 0,
        verified: 0,
        projectAdded: 0,
        reportViewed: 0,
        returnedToReport: 0,
        paid: 0,
        paidAfterFirstScan: 0,
        visitToRegistrationPct: 100,
        registrationToFirstScanPct: 0,
        firstScanToPaymentPct: null,
        reportToReturnPct: null,
      },
    ]);
    const clauses = productEvent.findMany.mock.calls[0][0].where.OR;
    expect(clauses).toContainEqual({ name: TAG_HELPER_EVENTS.prepare });
    expect(clauses).toContainEqual({ name: TAG_HELPER_EVENTS.copy });
    expect(tx.$executeRawUnsafe).toHaveBeenCalledWith(
      'SET TRANSACTION READ ONLY',
    );
    expect(productEvent.createMany).not.toHaveBeenCalled();
    expect(productEvent.updateMany).not.toHaveBeenCalled();
  });
});
