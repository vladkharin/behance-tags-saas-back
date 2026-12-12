import { ConfigService } from '@nestjs/config';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../prisma/prisma.service';

type Scenario = 'observed' | 'declared' | 'internal';
type EventInsert = { data: Record<string, unknown>[]; skipDuplicates: boolean };
type EventQuery = { where: { name?: string; isInternal?: boolean } };

function telemetry(scenario: Scenario) {
  const productEvent = {
    findFirst: jest
      .fn<Promise<Record<string, unknown> | null>, [EventQuery]>()
      .mockImplementation(({ where }) =>
        Promise.resolve(
          where.name === 'PAGE_VISIT' && scenario === 'observed'
            ? {
                id: 'first-page',
                source: 'google',
                landingPath: '/guides/case',
                createdAt: new Date('2026-12-08T09:00:00Z'),
              }
            : null,
        ),
      ),
    createMany: jest
      .fn<Promise<{ count: number }>, [EventInsert]>()
      .mockResolvedValue({ count: 1 }),
    updateMany: jest
      .fn<Promise<{ count: number }>, [unknown]>()
      .mockResolvedValue({ count: 1 }),
  };
  const tx = {
    productEvent,
    $executeRaw: jest.fn<Promise<number>, unknown[]>().mockResolvedValue(1),
  };
  const transaction = jest.fn((callback: (value: typeof tx) => Promise<void>) =>
    callback(tx),
  );
  const events = new EventsService(
    { productEvent, $transaction: transaction } as unknown as PrismaService,
    new ConfigService(),
  );
  return { events, productEvent, tx };
}

describe('Signup telemetry projection compatibility', () => {
  it.each<Scenario>(['observed', 'declared', 'internal'])(
    'preserves %s database event semantics while removing private call arguments',
    async (scenario) => {
      const before = telemetry(scenario);
      const after = telemetry(scenario);
      const fullUser = {
        id: 'account',
        email: 'owner@example.test',
        createdAt: new Date('2026-12-08T10:00:00Z'),
        passwordHash: 'private-hash',
        verificationCode: '123456',
        pendingProjectUrl:
          'https://www.behance.net/gallery/123456/Private-Link',
        pendingProjectDraftId: 'private-generation',
      };
      const fullDto = {
        email: fullUser.email,
        password: 'private-password',
        pendingProject: { url: fullUser.pendingProjectUrl },
        visitorId: '11111111-1111-4111-8111-111111111111',
        acquisitionSource: 'behance',
        acquisitionLandingPath: '/demo',
        analyticsInternal: scenario === 'internal',
      };
      // Baseline passed full User/DTO objects. Auth HTTP tests separately assert
      // that register now passes exactly these two projections to this service.
      const identity = {
        id: fullUser.id,
        email: fullUser.email,
        createdAt: fullUser.createdAt,
      };
      const acquisition = {
        visitorId: fullDto.visitorId,
        acquisitionSource: fullDto.acquisitionSource,
        acquisitionLandingPath: fullDto.acquisitionLandingPath,
        analyticsInternal: fullDto.analyticsInternal,
      };
      await before.events.registered(fullUser, fullDto);
      await after.events.registered(identity, acquisition);
      expect(after.productEvent.findFirst.mock.calls).toEqual(
        before.productEvent.findFirst.mock.calls,
      );
      expect(after.productEvent.createMany.mock.calls).toEqual(
        before.productEvent.createMany.mock.calls,
      );
      expect(after.productEvent.updateMany.mock.calls).toEqual(
        before.productEvent.updateMany.mock.calls,
      );
      expect(after.tx.$executeRaw.mock.calls).toEqual(
        before.tx.$executeRaw.mock.calls,
      );
      expect(
        after.productEvent.createMany.mock.calls[0][0].data[0],
      ).toMatchObject({
        name: 'REGISTERED',
        userId: 'account',
        entityId: 'account',
        source: scenario === 'observed' ? 'google' : 'behance',
        landingPath: scenario === 'observed' ? '/guides/case' : '/demo',
        attributionKind:
          scenario === 'observed' ? 'observed-visit' : 'client-declared',
        isInternal: scenario === 'internal',
        dedupeKey: 'REGISTERED:account:account',
      });
      expect(
        JSON.stringify(after.productEvent.createMany.mock.calls),
      ).not.toMatch(
        /Private-Link|private-password|private-hash|123456|private-generation/,
      );
    },
  );
});
