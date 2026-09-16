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
      },
      tag: {
        count: jest.fn().mockResolvedValue(150),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AdminService,
        { provide: PrismaService, useValue: prisma },
      ],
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
        .mockResolvedValueOnce(5)   // today
        .mockResolvedValueOnce(25)  // 7d
        .mockResolvedValueOnce(80)  // 30d
        .mockResolvedValueOnce(120) // free
        .mockResolvedValueOnce(20)  // daily
        .mockResolvedValueOnce(10); // pro

      prisma.payment.findMany.mockResolvedValue([
        { amount: 890, currency: 'RUB', createdAt: new Date() },
        { amount: 390, currency: 'RUB', createdAt: new Date() },
        { amount: 8.99, currency: 'USD', createdAt: new Date() },
      ]);

      const summary = await service.getSummary();

      expect(summary.users.total).toBe(150);
      expect(summary.users.plans.FREE).toBe(120);
      expect(summary.users.plans.PRO_STREAM).toBe(10);
      expect(summary.finance.totalRevenueRub).toBe(1280);
      expect(summary.finance.totalRevenueUsd).toBe(8.99);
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
});
