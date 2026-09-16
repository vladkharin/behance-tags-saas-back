import { Test, TestingModule } from '@nestjs/testing';
import { BillingController } from './billing.controller';
import { PrismaService } from '../prisma/prisma.service';
import { RobokassaService } from './robokassa.service';
import { LavaService } from './lava.service';
import { ConfigService } from '@nestjs/config';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';

describe('BillingController', () => {
  let controller: BillingController;
  let prisma: any;
  let robokassa: any;
  let lava: any;
  let configService: any;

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

    configService = {
      get: jest.fn((key: string) => {
        if (key === 'LAVA_OFFER_ID_DAILY_FRESH') return 'offer_daily_123';
        if (key === 'LAVA_OFFER_ID_PRO_STREAM') return 'offer_pro_456';
        if (key === 'LAVA_OFFER_ID_500') return 'offer_fuel_500';
        if (key === 'LAVA_OFFER_ID_2000') return 'offer_fuel_2000';
        if (key === 'LAVA_WEBHOOK_LOGIN') return 'lavaAdmin';
        if (key === 'LAVA_WEBHOOK_PASSWORD') return 'secretLavaPass';
        return null;
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [BillingController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: RobokassaService, useValue: robokassa },
        { provide: LavaService, useValue: lava },
        { provide: ConfigService, useValue: configService },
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

    it('creates payment via Lava for USD currency', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'user-1', email: 'usd@example.com' });
      lava.createInvoice.mockResolvedValue('https://lava.top/invoice/777');

      const result = await controller.createPayment('user-1', {
        target: 'DAILY_FRESH',
        type: 'PLAN',
        currency: 'USD',
      });

      expect(result).toEqual({ url: 'https://lava.top/invoice/777' });
      expect(lava.createInvoice).toHaveBeenCalledWith(
        'usd@example.com',
        'offer_daily_123',
        3.99,
        'USD',
      );
    });

    it('throws BadRequestException if Lava offer ID is missing in env', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'user-1', email: 'usd@example.com' });
      configService.get.mockReturnValue(null); // No offer key

      await expect(
        controller.createPayment('user-1', {
          target: 'PRO_STREAM',
          type: 'PLAN',
          currency: 'USD',
        }),
      ).rejects.toThrow(BadRequestException);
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

  describe('lavaWebhook', () => {
    const validAuthHeader = `Basic ${Buffer.from('lavaAdmin:secretLavaPass').toString('base64')}`;

    it('throws UnauthorizedException if basic auth header is invalid', async () => {
      await expect(
        controller.lavaWebhook({ status: 'success' }, 'Basic invalid_base64'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('ignores webhook if status is not success', async () => {
      const res = await controller.lavaWebhook(
        { status: 'pending', email: 'test@example.com' },
        validAuthHeader,
      );
      expect(res).toEqual({ status: 'ignored' });
    });

    it('returns success if transaction already processed (idempotent)', async () => {
      prisma.payment.findUnique.mockResolvedValue({
        id: 'pay-1',
        externalId: 'tx-999',
        status: 'SUCCESS',
      });

      const res = await controller.lavaWebhook(
        { status: 'success', id: 'tx-999', email: 'test@example.com' },
        validAuthHeader,
      );

      expect(res).toEqual({ status: 'success' });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('returns error if user not found', async () => {
      prisma.payment.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue(null);

      const res = await controller.lavaWebhook(
        { status: 'success', id: 'tx-100', email: 'nonexistent@example.com' },
        validAuthHeader,
      );

      expect(res).toEqual({ status: 'error', message: 'User not found' });
    });

    it('successfully processes PRO_STREAM subscription from Lava webhook', async () => {
      prisma.payment.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue({
        id: 'u-lava',
        email: 'lava_pro@example.com',
        plan: 'FREE',
      });

      const res = await controller.lavaWebhook(
        {
          status: 'success',
          id: 'tx-pro-1',
          email: 'lava_pro@example.com',
          offerId: 'offer_pro_456',
          amount: 8.99,
        },
        validAuthHeader,
      );

      expect(res).toEqual({ status: 'success' });
      expect(prisma.$transaction).toHaveBeenCalled();
    });

    it('successfully processes FUEL pack 500 from Lava webhook', async () => {
      prisma.payment.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue({
        id: 'u-lava-fuel',
        email: 'fuel@example.com',
        plan: 'DAILY_FRESH',
        tagBalance: 200,
      });

      const res = await controller.lavaWebhook(
        {
          status: 'success',
          id: 'tx-fuel-1',
          email: 'fuel@example.com',
          offerId: 'offer_fuel_500',
          amount: 1.49,
        },
        validAuthHeader,
      );

      expect(res).toEqual({ status: 'success' });
      expect(prisma.$transaction).toHaveBeenCalled();
    });
  });
});
