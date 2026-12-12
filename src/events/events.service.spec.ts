import { EventsService, summarizeCohort } from './events.service';
import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
type EventInsert = {
  data: { name: string; dedupeKey: string }[];
  skipDuplicates: boolean;
};
const at = (n: number) => new Date(1700000000000 + n * 1000);
describe('Product measurement', () => {
  afterEach(() => jest.useRealTimers());
  it('counts an ordered registration cohort without treating repeated scans as users', () => {
    const result = summarizeCohort([
      {
        id: 'a',
        createdAt: at(0),
        productEvents: [
          'REGISTERED',
          'EMAIL_VERIFIED',
          'PROJECT_ADDED',
          'SCAN_COMPLETED',
          'SCAN_COMPLETED',
          'REPORT_VIEWED',
        ].map((name, i) => ({ name, createdAt: at(i) })),
      },
      {
        id: 'b',
        createdAt: at(0),
        productEvents: [
          { name: 'REGISTERED', createdAt: at(0) },
          { name: 'PAYMENT_COMPLETED', createdAt: at(1) },
          { name: 'REPORT_VIEWED', createdAt: at(2) },
        ],
      },
    ]);
    expect(result.stages.map((s) => s.users)).toEqual([2, 1, 1, 1, 1]);
    expect(result.stages[4].conversion).toBe(50);
    expect(result.paidUsers).toBe(1); // Payment can precede activation.
    expect(summarizeCohort([]).stages[0].conversion).toBeNull();
  });
  it('never includes explicitly test-mode payments in the compatible legacy paid counter', () => {
    const result = summarizeCohort([
      {
        id: 'test',
        createdAt: at(0),
        productEvents: [
          { name: 'REGISTERED', createdAt: at(0) },
          {
            name: 'PAYMENT_COMPLETED',
            source: 'robokassa-test',
            createdAt: at(1),
          },
        ],
      },
    ]);
    expect(result.paidUsers).toBe(0);
  });
  it('never counts another account’s or unfinished report', async () => {
    const prisma = {
      project: { findFirst: jest.fn().mockResolvedValue(null) },
      productEvent: { createMany: jest.fn() },
    };
    const service = new EventsService(
      prisma as unknown as PrismaService,
      new ConfigService(),
    );
    await expect(
      service.reportViewed('owner', 'foreign-project'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.project.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'foreign-project', userId: 'owner' },
      }),
    );
    expect(prisma.productEvent.createMany).not.toHaveBeenCalled();
    prisma.project.findFirst.mockResolvedValue({
      id: 'mine',
      lastAnalyzedAt: null,
    });
    await expect(service.reportViewed('owner', 'mine')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
  it('deduplicates visible reports and does not break the product when telemetry fails', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-12T10:00:00Z'));
    const prisma = {
      project: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'mine', lastAnalyzedAt: at(1) }),
      },
      productEvent: {
        createMany: jest
          .fn<Promise<{ count: number }>, [EventInsert]>()
          .mockResolvedValue({ count: 1 }),
      },
    };
    const service = new EventsService(
      prisma as unknown as PrismaService,
      new ConfigService(),
    );
    await service.reportViewed('owner', 'mine');
    expect(prisma.productEvent.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          name: 'REPORT_VIEWED',
          userId: 'owner',
          dedupeKey: 'report-view-v2:owner:mine:2026-12-12',
        }),
      ],
      skipDuplicates: true,
    });
    await service.reportViewed('owner', 'mine');
    const first = prisma.productEvent.createMany.mock.calls[0][0];
    expect(prisma.productEvent.createMany.mock.calls[1][0]).toEqual(first);
    jest.setSystemTime(new Date('2026-12-13T00:01:00Z'));
    await service.reportViewed('owner', 'mine');
    expect(prisma.productEvent.createMany.mock.calls[2][0]).toMatchObject({
      data: [{ dedupeKey: 'report-view-v2:owner:mine:2026-12-13' }],
      skipDuplicates: true,
    });
    prisma.productEvent.createMany.mockRejectedValue(
      new Error('database unavailable'),
    );
    await expect(service.reportViewed('owner', 'mine')).resolves.toEqual({
      success: true,
    });
  });
});
