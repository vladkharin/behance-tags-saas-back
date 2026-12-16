import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import { BillingController } from './billing.controller';

describe('Billing ownership and idempotency', () => {
  let prisma: any, robo: any, lava: any, controller: BillingController;
  const owner = '11111111-1111-4111-8111-111111111111';
  const order = {
    id: 'payment-1',
    userId: owner,
    orderNumber: 23,
    provider: 'ROBOKASSA',
    status: 'PENDING',
    type: 'PLAN',
    targetName: 'DAILY_FRESH',
    amount: 390,
    currency: 'RUB',
  };
  const callback = {
    InvId: '23',
    OutSum: '390.000000',
    SignatureValue: 'valid',
    shp_userId: owner,
    EMail: 'payer@example.com',
  };
  const basic = 'Basic ' + Buffer.from('login:secret').toString('base64');
  beforeEach(() => {
    prisma = {
      productEvent: { createMany: jest.fn() },
      user: {
        findUnique: jest
          .fn()
          .mockResolvedValue({
            id: owner,
            email: 'owner@example.com',
            isEmailVerified: true,
          }),
        update: jest.fn(),
      },
      payment: {
        create: jest.fn().mockResolvedValue(order),
        findUnique: jest.fn().mockResolvedValue(order),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: jest.fn(),
    };
    prisma.$transaction.mockImplementation((fn: any) => fn(prisma));
    robo = {
      generatePaymentUrl: jest
        .fn()
        .mockReturnValue('https://auth.robokassa.ru/pay'),
      verifySignature: jest.fn().mockReturnValue(true),
    };
    lava = {
      createInvoice: jest
        .fn()
        .mockResolvedValue({ id: 'invoice-1', url: 'https://lava.top/pay' }),
    };
    const config: any = {
      get: (key: string) =>
        ({
          LAVA_WEBHOOK_LOGIN: 'login',
          LAVA_WEBHOOK_PASSWORD: 'secret',
          LAVA_OFFER_ID_DAILY_FRESH: 'offer',
          LAVA_OFFER_ID_PRO_STREAM: 'offer-pro',
          LAVA_OFFER_ID_500: 'fuel-small',
          LAVA_OFFER_ID_2000: 'fuel-large',
        })[key],
    };
    controller = new BillingController(prisma, robo, lava, config);
  });
  it('rejects an account switch after confirmation', async () => {
    await expect(
      controller.createPayment(owner, {
        expectedUserId: 'other',
        target: 'DAILY_FRESH',
        type: 'PLAN',
        currency: 'RUB',
      }),
    ).rejects.toThrow(ConflictException);
    expect(prisma.payment.create).not.toHaveBeenCalled();
  });
  it('binds the order to the confirmed owner and prefills email', async () => {
    await controller.createPayment(owner, {
      expectedUserId: owner,
      target: 'DAILY_FRESH',
      type: 'PLAN',
      currency: 'RUB',
    });
    expect(prisma.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ userId: owner, amount: 390 }),
      }),
    );
    expect(robo.generatePaymentUrl).toHaveBeenCalledWith(
      owner,
      390,
      23,
      expect.any(String),
      'owner@example.com',
    );
  });
  it('requires a verified account', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: owner,
      isEmailVerified: false,
    });
    await expect(
      controller.createPayment(owner, {
        expectedUserId: owner,
        target: 'DAILY_FRESH',
        type: 'PLAN',
        currency: 'RUB',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.payment.create).not.toHaveBeenCalled();
  });
  it('marks a failed Robokassa setup as failed instead of leaving an active invoice', async () => {
    robo.generatePaymentUrl.mockImplementation(() => {
      throw new Error('gateway unavailable');
    });
    await expect(
      controller.createPayment(owner, {
        expectedUserId: owner,
        target: 'DAILY_FRESH',
        type: 'PLAN',
        currency: 'RUB',
      }),
    ).rejects.toThrow('gateway unavailable');
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: order.id },
      data: { status: 'FAILED' },
    });
  });
  it('ignores a bad signature without crediting', async () => {
    robo.verifySignature.mockReturnValue(false);
    expect(await controller.robokassaResult(callback)).toBe('bad sign');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it.each([
    { shp_userId: 'other' },
    { OutSum: '1.000000' },
    { OutSum: '390oops' },
  ])('rejects mismatched callback %j', async (changes) => {
    await expect(
      controller.robokassaResult({ ...callback, ...changes }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
  it('saves payer email but credits the immutable order owner', async () => {
    expect(await controller.robokassaResult(callback)).toBe('OK23');
    expect(prisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          payerEmail: 'payer@example.com',
          status: 'SUCCESS',
        }),
      }),
    );
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: owner } }),
    );
  });
  it.each([['0', 'robokassa-live'], ['1', 'robokassa-test']])('labels confirmed Robokassa payment analytics for mode %s', async (mode, source) => {
    controller = new BillingController(prisma, robo, lava, { get: (key: string) => key === 'ROBO_IS_TEST' ? mode : undefined } as any);
    expect(await controller.robokassaResult(callback)).toBe('OK23');
    expect(prisma.productEvent.createMany).toHaveBeenCalledWith({ data: [{ name: 'PAYMENT_COMPLETED', source, userId: owner, entityId: order.id, dedupeKey: `payment:${order.id}` }], skipDuplicates: true });
    expect(prisma.user.update).toHaveBeenCalledWith(expect.objectContaining({where:{id:owner}}));
  });

  it('credits once when callbacks compete', async () => {
    let claimed = false;
    prisma.payment.updateMany.mockImplementation(async ({ where }: any) => {
      if (!where.status || claimed) return { count: 0 };
      claimed = true;
      return { count: 1 };
    });
    await Promise.all([
      controller.robokassaResult(callback),
      controller.robokassaResult(callback),
    ]);
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
  });
  it('does not repeat an already credited order', async () => {
    prisma.payment.updateMany.mockResolvedValue({ count: 0 });
    await controller.robokassaResult(callback);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
  it('fuel does not reset or replace the subscription', async () => {
    prisma.payment.findUnique.mockResolvedValue({
      ...order,
      type: 'FUEL',
      targetName: '2000',
    });
    await controller.robokassaResult(callback);
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: owner },
      data: { tagBalance: { increment: 2000 } },
    });
  });
  it.each(['DAILY_FRESH', 'PRO_STREAM'])(
    'blocks USD plan %s before persisting an order or contacting a gateway',
    async (target) => {
      await expect(controller.createPayment(owner, {
        expectedUserId: owner, type: 'PLAN', target, currency: 'USD',
      })).rejects.toThrow('Оплата тарифов в USD');
      expect(prisma.payment.create).not.toHaveBeenCalled();
      expect(lava.createInvoice).not.toHaveBeenCalled();
      expect(robo.generatePaymentUrl).not.toHaveBeenCalled();
    },
  );
  it('never falls back to the USD price for another currency', async () => {
    await expect(controller.createPayment(owner, {
      expectedUserId: owner, type: 'FUEL', target: '500',
      currency: 'EUR' as never,
    })).rejects.toThrow(BadRequestException);
    expect(prisma.payment.create).not.toHaveBeenCalled();
    expect(lava.createInvoice).not.toHaveBeenCalled();
  });
  it.each([
    ['500', 1.49, 'fuel-small'],
    ['2000', 3.99, 'fuel-large'],
  ] as const)('links a USD invoice to fuel pack %s before returning its URL', async (target, amount, offer) => {
    prisma.payment.create.mockResolvedValue({
      ...order, type: 'FUEL', targetName: target, provider: 'LAVA',
      amount, currency: 'USD',
    });
    expect(await controller.createPayment(owner, {
      expectedUserId: owner, target, type: 'FUEL', currency: 'USD',
    })).toEqual({ url: 'https://lava.top/pay' });
    expect(prisma.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        amount, currency: 'USD', provider: 'LAVA', userId: owner,
        type: 'FUEL', targetName: target,
      }),
    });
    expect(lava.createInvoice).toHaveBeenCalledWith(
      'owner@example.com', offer, amount, 'USD',
    );
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: order.id },
      data: { externalId: 'invoice-1' },
    });
  });
  it('refuses an unlinked invoice rather than matching a user by email', async () => {
    prisma.payment.findUnique.mockResolvedValue(null);
    await expect(
      controller.lavaWebhook(
        {
          eventType: 'payment.success',
          contractId: 'unlinked',
          buyer: { email: 'owner@example.com' },
        },
        basic,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
  it('Lava credits the order owner when buyer email differs', async () => {
    prisma.payment.findUnique.mockResolvedValue({
      ...order,
      provider: 'LAVA',
      externalId: 'invoice-1',
      amount: 3.99,
      currency: 'USD',
    });
    await controller.lavaWebhook(
      {
        eventType: 'payment.success',
        contractId: 'invoice-1',
        amount: 3.99,
        currency: 'USD',
        buyer: { email: 'other@example.com' },
      },
      basic,
    );
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: owner } }),
    );
    expect(prisma.productEvent.createMany).toHaveBeenCalledWith({data:[{name:'PAYMENT_COMPLETED',source:'lava',userId:owner,entityId:order.id,dedupeKey:`payment:${order.id}`}],skipDuplicates:true});
  });
  it('rejects an unauthenticated Lava notification', async () => {
    await expect(
      controller.lavaWebhook({ eventType: 'payment.success' }, 'Basic invalid'),
    ).rejects.toThrow(UnauthorizedException);
  });
});
