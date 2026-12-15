import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { EventsService } from './events.service';
const v1 = '11111111-1111-4111-8111-111111111111',
  v2 = '22222222-2222-4222-8222-222222222222',
  v3 = '33333333-3333-4333-8333-333333333333';
const at = (minutes: number) => new Date(Date.now() + minutes * 60000);
describe('Admin funnel interaction projection', () => {
  it('reads CTA events, excludes known QA and concurrent internal flags, and leaves acquisition independent', async () => {
    const reg = (userId: string, visitorId: string, minute: number) => ({
      name: 'REGISTERED',
      userId,
      visitorId,
      createdAt: at(minute),
      source: 'direct',
      landingPath: '/',
      trafficClass: 'browser',
      attributionKind: 'client-declared',
      isInternal: false,
    });
    const click = (
      visitorId: string,
      entityId: string,
      minute: number,
      isInternal = false,
    ) => ({
      name: 'CTA_CLICK',
      visitorId,
      entityId,
      createdAt: at(minute),
      source: 'direct',
      landingPath: '/',
      trafficClass: 'browser',
      attributionKind: 'client-click',
      isInternal,
    });
    const qaReg = reg('qa', v1, -90),
      realReg = reg('real', v2, -50);
    const users = [
      {
        id: 'qa',
        email: 'qa@example.test',
        createdAt: qaReg.createdAt,
        productEvents: [qaReg],
      },
      {
        id: 'real',
        email: 'person@example.test',
        createdAt: realReg.createdAt,
        productEvents: [
          realReg,
          { name: 'EMAIL_VERIFIED', createdAt: at(-45) },
          { name: 'PROJECT_ADDED', entityId: 'own', createdAt: at(-40) },
          { name: 'SCAN_COMPLETED', entityId: 'own', createdAt: at(-30) },
        ],
      },
    ];
    type Query = { where: { OR: { name?: string }[] } };
    const productEvent = {
      findMany: jest
        .fn<Promise<unknown[]>, [Query]>()
        .mockResolvedValue([
          qaReg,
          realReg,
          click(v1, '/#landing_register', -100),
          click(v2, '/#landing_demo', -60),
          click(v3, '/demo#demo_register', -20),
          click(v3, '/guides/case#guide_demo', -19, true),
        ]),
      findFirst: jest.fn().mockResolvedValue({ createdAt: at(-100) }),
      createMany: jest.fn(),
      updateMany: jest.fn(),
    };
    const tx = {
      user: { findMany: jest.fn().mockResolvedValue(users) },
      productEvent,
      $executeRawUnsafe: jest.fn().mockResolvedValue(0),
    };
    const prisma = {
      $transaction: (callback: (value: typeof tx) => Promise<unknown>) =>
        callback(tx),
    };
    const service = new EventsService(
      prisma as unknown as PrismaService,
      new ConfigService({ ANALYTICS_EXCLUDED_EMAILS: 'QA@example.test' }),
    );
    const result = await service.funnel();
    expect(result.interactions.rows).toEqual([
      {
        path: '/',
        cta: 'landing_demo',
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
    ]);
    expect(result.interactions.model).toBe('unique-browser-cta');
    expect(
      productEvent.findMany.mock.calls[0][0].where.OR.some(
        (part) => part.name === 'CTA_CLICK',
      ),
    ).toBe(true);
    expect(result.acquisition.totals.visitors).toBe(0);
    expect(result.acquisition.unattributedRegistrations).toBe(1);
    expect(result.acquisition.internalExcludedUsers).toBe(1);
    expect(productEvent.createMany).not.toHaveBeenCalled();
    expect(productEvent.updateMany).not.toHaveBeenCalled();
    expect(tx.$executeRawUnsafe).toHaveBeenCalledWith(
      'SET TRANSACTION READ ONLY',
    );
  });
});
