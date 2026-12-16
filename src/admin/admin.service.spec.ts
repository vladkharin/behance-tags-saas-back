import { Test, TestingModule } from '@nestjs/testing';
import { AdminService } from './admin.service';
import { PrismaService } from '../prisma/prisma.service';
import { NotFoundException } from '@nestjs/common';

describe('AdminService', () => {
  let service: AdminService;
  let prisma: any;

  beforeEach(async () => {
    prisma = {
      user: {
        count: jest.fn().mockResolvedValue(10),
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn(),
      },
      payment: {
        count: jest.fn().mockResolvedValue(5),
        findMany: jest.fn().mockResolvedValue([]),
      },
      project: {
        count: jest.fn().mockResolvedValue(25),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn(),
      },
      tag: {
        count: jest.fn().mockResolvedValue(150),
      },
    };

    prisma.$queryRaw = jest.fn();
    prisma.$transaction = jest.fn((callback) => callback(prisma));

    const module: TestingModule = await Test.createTestingModule({
      providers: [AdminService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    service = module.get<AdminService>(AdminService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getSummary', () => {
    it('aggregates user counts and financial metrics', async () => {
      prisma.user.count
        .mockResolvedValueOnce(150) // total
        .mockResolvedValueOnce(5) // today
        .mockResolvedValueOnce(25) // 7d
        .mockResolvedValueOnce(80) // 30d
        .mockResolvedValueOnce(120) // free
        .mockResolvedValueOnce(20) // daily
        .mockResolvedValueOnce(10); // pro

      prisma.payment.findMany.mockResolvedValue([
        { amount: 890, currency: 'RUB', createdAt: new Date() },
        { amount: 390, currency: 'RUB', createdAt: new Date() },
        { amount: 8.99, currency: 'USD', createdAt: new Date() },
        { amount: 7.99, currency: 'EUR', createdAt: new Date() },
      ]);

      const summary = await service.getSummary();
      // A confirmed sale remains in the audit trail after a full refund.
      for (const call of [1, 2]) {
        expect(prisma.payment.findMany).toHaveBeenNthCalledWith(
          call,
          expect.objectContaining({
            where: expect.objectContaining({
              status: 'SUCCESS',
              workshopRefund: null,
            }),
          }),
        );
      }

      expect(summary.users.total).toBe(150);
      expect(summary.users.plans.FREE).toBe(120);
      expect(summary.users.plans.PRO_STREAM).toBe(10);
      expect(summary.finance.totalRevenueRub).toBe(1280);
      expect(summary.finance.totalRevenueUsd).toBe(8.99);
      expect(summary.finance.totalRevenueEur).toBe(7.99);
      expect(
        summary.chartTimeline.reduce((sum, day) => sum + day.revenueRub, 0),
      ).toBe(1280);
      expect(
        summary.chartTimeline.reduce((sum, day) => sum + day.revenueEur, 0),
      ).toBe(7.99);
    });
  });

  describe('getUsers', () => {
    it('returns paginated and formatted users list with aggregate views and likes', async () => {
      prisma.user.count.mockResolvedValue(1);
      prisma.user.findMany.mockResolvedValue([
        {
          id: 'u-1',
          email: 'designer@behance.com',
          name: 'Designer',
          plan: 'PRO_STREAM',
          tagBalance: 5000,
          planExpiresAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          _count: { projects: 2, payments: 1 },
          projects: [
            {
              id: 'p-1',
              title: 'Branding',
              views: 100,
              appreciations: 20,
              lastAnalyzedAt: new Date('2026-09-10'),
            },
            {
              id: 'p-2',
              title: 'UI Kit',
              views: 300,
              appreciations: 50,
              lastAnalyzedAt: new Date('2026-09-15'),
            },
          ],
        },
      ]);

      const result = await service.getUsers({
        page: 1,
        limit: 10,
        search: 'designer',
      });

      expect(result.total).toBe(1);
      expect(result.items.length).toBe(1);
      expect(result.items[0].totalViews).toBe(400);
      expect(result.items[0].totalLikes).toBe(70);
      expect(result.items[0].projectsCount).toBe(2);
      expect(result.totalPages).toBe(1);
    });
  });

  describe('getUserDetails', () => {
    it('throws NotFoundException if user does not exist', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(service.getUserDetails('non-existent')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('returns structured user profile with projects and payments', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'u-1',
        email: 'test@example.com',
        name: 'Alex',
        plan: 'PRO_STREAM',
        tagBalance: 5000,
        projects: [],
        payments: [],
      });

      const user = await service.getUserDetails('u-1');
      expect(user.id).toBe('u-1');
      expect(user.email).toBe('test@example.com');
      expect(user.plan).toBe('PRO_STREAM');
    });
  });

  describe('updateUserPlan', () => {
    it('throws NotFoundException if user to update does not exist', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.updateUserPlan('not-found', { plan: 'DAILY_FRESH' as any }),
      ).rejects.toThrow(NotFoundException);
    });

    it('updates user plan and expiration date', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'u-1', plan: 'FREE' });
      prisma.user.update.mockResolvedValue({ id: 'u-1', plan: 'PRO_STREAM' });

      const dateStr = '2026-12-31T23:59:59.000Z';
      await service.updateUserPlan('u-1', {
        plan: 'PRO_STREAM' as any,
        planExpiresAt: dateStr,
      });

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u-1' },
        select: expect.objectContaining({
          id: true,
          email: true,
          plan: true,
          tagBalance: true,
        }),
        data: {
          plan: 'PRO_STREAM',
          planExpiresAt: new Date(dateStr),
        },
      });
    });
  });

  describe('adjustUserBalance', () => {
    it('throws NotFoundException if user not found', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.adjustUserBalance('unknown', { amount: 500, mode: 'SET' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('handles SET mode correctly', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'u-1', tagBalance: 100 });
      prisma.user.update.mockResolvedValue({ id: 'u-1', tagBalance: 500 });

      await service.adjustUserBalance('u-1', { amount: 500, mode: 'SET' });

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u-1' },
        select: expect.objectContaining({
          id: true,
          email: true,
          plan: true,
          tagBalance: true,
        }),
        data: { tagBalance: 500 },
      });
    });

    it('handles INCREMENT mode correctly', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'u-1', tagBalance: 100 });
      prisma.user.update.mockResolvedValue({ id: 'u-1', tagBalance: 300 });

      await service.adjustUserBalance('u-1', {
        amount: 200,
        mode: 'INCREMENT',
      });

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u-1' },
        select: expect.objectContaining({
          id: true,
          email: true,
          plan: true,
          tagBalance: true,
        }),
        data: { tagBalance: 300 },
      });
    });

    it('handles DECREMENT mode and prevents negative balance', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'u-1', tagBalance: 50 });
      prisma.user.update.mockResolvedValue({ id: 'u-1', tagBalance: 0 });

      await service.adjustUserBalance('u-1', {
        amount: 100,
        mode: 'DECREMENT',
      });

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u-1' },
        select: expect.objectContaining({
          id: true,
          email: true,
          plan: true,
          tagBalance: true,
        }),
        data: { tagBalance: 0 },
      });
    });
  });

  it('only projects public user fields from admin mutations', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'u-1',
      plan: 'FREE',
      tagBalance: 1,
    });
    prisma.user.update.mockResolvedValue({ id: 'u-1' });
    await service.updateUserPlan('u-1', { plan: 'FREE' as any });
    await service.adjustUserBalance('u-1', { mode: 'SET', amount: 1 });
    for (const [query] of prisma.user.update.mock.calls) {
      expect(query.select).toBeDefined();
      expect(query.select).not.toHaveProperty('passwordHash');
      expect(query.select).not.toHaveProperty('verificationCode');
      expect(query.select).not.toHaveProperty('verificationCodeExpires');
    }
  });

  it.each([NaN, -1, 0, 1.5, 101])(
    'rejects invalid activity limit %s before querying the database',
    async (limit) => {
      await expect(service.getActivityFeed(limit)).rejects.toThrow(
        'limit должен',
      );
      expect(prisma.user.findMany).not.toHaveBeenCalled();
    },
  );

  describe('getPayments', () => {
    it('returns filtered and paginated payments list', async () => {
      prisma.payment.count.mockResolvedValue(1);
      prisma.payment.findMany.mockResolvedValue([
        {
          id: 'pay-1',
          amount: 890,
          currency: 'RUB',
          status: 'SUCCESS',
          provider: 'ROBOKASSA',
          user: { id: 'u-1', email: 'payer@test.com', name: 'Payer' },
        },
      ]);

      const result = await service.getPayments({
        status: 'SUCCESS' as any,
        provider: 'ROBOKASSA' as any,
        page: 1,
        limit: 10,
      });

      expect(result.total).toBe(1);
      expect(result.items[0].id).toBe('pay-1');
      expect(result.totalPages).toBe(1);
    });
  });

  describe('getActivityFeed', () => {
    it('combines and sorts user, project, and payment events by date descending', async () => {
      const now = Date.now();
      prisma.user.findMany.mockResolvedValue([
        {
          id: 'u-1',
          email: 'registered@test.com',
          plan: 'FREE',
          createdAt: new Date(now - 10000),
        },
      ]);
      prisma.project.findMany.mockResolvedValue([
        {
          id: 'p-1',
          title: 'New Portfolio',
          url: 'https://behance.net/gallery/1',
          createdAt: new Date(now - 5000),
          user: { email: 'author@test.com' },
        },
      ]);
      prisma.payment.findMany.mockResolvedValue([
        {
          id: 'pay-1',
          amount: 890,
          currency: 'RUB',
          status: 'SUCCESS',
          type: 'PLAN',
          targetName: 'PRO_STREAM',
          provider: 'ROBOKASSA',
          createdAt: new Date(now),
          user: { email: 'buyer@test.com' },
        },
      ]);

      const feed = await service.getActivityFeed(10);

      expect(feed.length).toBe(3);
      // Most recent first: payment (now), then project (now - 5000), then user (now - 10000)
      expect(feed[0].type).toBe('PAYMENT');
      expect(feed[1].type).toBe('PROJECT_IMPORT');
      expect(feed[2].type).toBe('USER_REGISTER');
    });
  });
});
