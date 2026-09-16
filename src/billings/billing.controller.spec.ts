import { Test, TestingModule } from '@nestjs/testing';
import { BillingController } from './billing.controller';
import { PrismaService } from '../prisma/prisma.service';
import { RobokassaService } from './robokassa.service';
import { LavaService } from './lava.service';
import { ConfigService } from '@nestjs/config';
import { BadRequestException } from '@nestjs/common';

describe('BillingController', () => {
  let controller: BillingController;
  let prisma: any;
  let robokassa: any;
  let lava: any;

  beforeEach(async () => {
    prisma = {
      user: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      payment: {
        create: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      $transaction: jest.fn().mockImplementation((promises) => Promise.all(promises)),
    };

    robokassa = {
      generatePaymentUrl: jest.fn().mockReturnValue('https://auth.robokassa.ru/test-url'),
      verifySignature: jest.fn(),
    };

    lava = {
      createInvoice: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [BillingController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: RobokassaService, useValue: robokassa },
        { provide: LavaService, useValue: lava },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn(),
          },
        },
      ],
    }).compile();

    controller = module.get<BillingController>(BillingController);
  });

  describe('createPayment', () => {
    it('throws BadRequestException if user is not found', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        controller.createPayment('non-existent-user', {
          target: 'PRO_STREAM',
          type: 'PLAN',
          currency: 'RUB',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException on invalid target plan', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'user-1' });

      await expect(
        controller.createPayment('user-1', {
          target: 'INVALID_PLAN',
          type: 'PLAN',
          currency: 'RUB',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('generates a valid Robokassa payment URL for RUB currency', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'user-1', email: 'test@example.com' });
      prisma.payment.create.mockResolvedValue({
        id: 'pay-123',
        orderNumber: 42,
        amount: 890,
      });

      const result = await controller.createPayment('user-1', {
        target: 'PRO_STREAM',
        type: 'PLAN',
        currency: 'RUB',
      });

      expect(result).toEqual({ url: 'https://auth.robokassa.ru/test-url' });
      expect(prisma.payment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: 'user-1',
            amount: 890,
            currency: 'RUB',
            targetName: 'PRO_STREAM',
          }),
        }),
      );
    });
  });

  describe('robokassaResult (Webhook)', () => {
    it('returns "bad sign" if signature verification fails', async () => {
      robokassa.verifySignature.mockReturnValue(false);

      const result = await controller.robokassaResult({
        OutSum: '890.00',
        InvId: '42',
        SignatureValue: 'invalid_sign',
        shp_userId: 'user-1',
      });

      expect(result).toBe('bad sign');
    });

    it('returns OK if payment already succeeded (idempotent)', async () => {
      robokassa.verifySignature.mockReturnValue(true);
      prisma.payment.findUnique.mockResolvedValue({
        id: 'pay-123',
        orderNumber: 42,
        status: 'SUCCESS',
      });

      const result = await controller.robokassaResult({
        OutSum: '890.00',
        InvId: '42',
        SignatureValue: 'valid_sign',
        shp_userId: 'user-1',
      });

      expect(result).toBe('OK42');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('successfully updates user plan to PRO_STREAM and returns OK42', async () => {
      robokassa.verifySignature.mockReturnValue(true);
      prisma.payment.findUnique.mockResolvedValue({
        id: 'pay-123',
        orderNumber: 42,
        status: 'PENDING',
        type: 'PLAN',
        targetName: 'PRO_STREAM',
        user: { id: 'user-1', plan: 'FREE' },
      });

      const result = await controller.robokassaResult({
        OutSum: '890.00',
        InvId: '42',
        SignatureValue: 'valid_sign',
        shp_userId: 'user-1',
      });

      expect(result).toBe('OK42');
      expect(prisma.$transaction).toHaveBeenCalled();
    });
  });
});
