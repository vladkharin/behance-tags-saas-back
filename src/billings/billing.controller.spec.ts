import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import { BillingController } from './billing.controller';
import { RobokassaService } from './robokassa.service';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';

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
  const small = 'a2000000-0000-4000-8000-000000000001';
  const large = 'b4000000-0000-4000-8000-000000000002';
  const contractId = 'c0000000-0000-4000-8000-000000000003';
  let settings: Record<string, string | undefined>;
  const basic = 'Basic ' + Buffer.from('login:secret').toString('base64');
  beforeEach(() => {
    prisma = {
      $queryRaw: jest
        .fn()
        .mockResolvedValue([{ plan: 'FREE', planExpiresAt: null }]),
      productEvent: { createMany: jest.fn() },
      user: {
        findUnique: jest.fn().mockResolvedValue({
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
      assertCheckoutReady: jest.fn(),
      acceptsResultMode: jest.fn().mockReturnValue(true),
      generatePaymentUrl: jest
        .fn()
        .mockReturnValue('https://auth.robokassa.ru/pay'),
      verifySignature: jest.fn().mockReturnValue(true),
    };
    lava = {
      isAvailable: jest.fn().mockReturnValue(true),
      createInvoice: jest
        .fn()
        .mockResolvedValue({ id: contractId, url: 'https://lava.top/pay' }),
    };
    settings = {
      LAVA_WEBHOOK_LOGIN: 'login',
      LAVA_WEBHOOK_PASSWORD: 'secret',
      LAVA_OFFER_ID_DAILY_FRESH: 'a0000000-0000-4000-8000-000000000011',
      LAVA_OFFER_ID_PRO_STREAM: 'a0000000-0000-4000-8000-000000000012',
      LAVA_OFFER_ID_500: 'a0000000-0000-4000-8000-000000000013',
      LAVA_OFFER_ID_2000: 'a0000000-0000-4000-8000-000000000014',
      LAVA_OFFER_ID_FUEL_USD_2000: small,
      LAVA_OFFER_ID_FUEL_USD_4000: large,
    };
    const config = { get: (key: string) => settings[key] } as ConfigService;
    controller = new BillingController(prisma, robo, lava, config);
  });
  it.each([
    ['DAILY_FRESH', '2027-01-03T22:00:00+05:00', '2027-02-02T17:00:00.000Z'],
    ['DAILY_FRESH', '2026-12-01T10:00:00Z', '2027-01-21T00:00:00.000Z'],
    ['DAILY_FRESH', '2026-12-22T00:00:00Z', '2027-01-21T00:00:00.000Z'],
    ['PRO_STREAM', '2027-01-10T00:00:00Z', '2027-01-21T00:00:00.000Z'],
  ])(
    'extends only the unused part of the same plan %s %s',
    async (plan, date, end) => {
      const clock = jest
        .spyOn(Date, 'now')
        .mockReturnValue(Date.parse('2026-12-22T00:00:00Z'));
      try {
        const store = prisma as {
          $queryRaw: jest.Mock;
          user: { update: jest.Mock };
        };
        store.$queryRaw.mockResolvedValue([
          { plan, planExpiresAt: new Date(date) },
        ]);
        expect(await controller.robokassaResult(callback)).toBe('OK23');
        expect(store.$queryRaw).toHaveBeenCalledWith(expect.anything(), owner);
        expect(store.user.update).toHaveBeenCalledWith({
          where: { id: owner },
          data: {
            plan: 'DAILY_FRESH',
            tagBalance: { increment: 1500 },
            planExpiresAt: new Date(end),
          },
        });
      } finally {
        clock.mockRestore();
      }
    },
  );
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
  describe('Robokassa mode isolation with the actual signature verifier', () => {
    function configure(mode: string | undefined, environment = 'production') {
      const config = new ConfigService({
        NODE_ENV: environment,
        ROBO_IS_TEST: mode,
        ROBO_MERCHANT_LOGIN: 'fixture',
        ROBO_PASSWORD_1: 'production-one',
        ROBO_PASSWORD_2: 'production-two',
        ROBO_TEST_PASSWORD_1: 'synthetic-one',
        ROBO_TEST_PASSWORD_2: 'synthetic-two',
      });
      controller = new BillingController(
        prisma,
        new RobokassaService(config),
        lava,
        config,
      );
    }
    function signed(password: string, sum = callback.OutSum) {
      return {
        ...callback,
        OutSum: sum,
        SignatureValue: createHash('md5')
          .update(`${sum}:${callback.InvId}:${password}:shp_userId=${owner}`)
          .digest('hex')
          .toUpperCase(),
      };
    }
    function untouched() {
      expect(prisma.payment.findUnique).not.toHaveBeenCalled();
      expect(prisma.payment.updateMany).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.productEvent.createMany).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
    }
    it.each(['1', 'true', ''])(
      'blocks mode "%s" before creating a production order',
      async (mode) => {
        configure(mode);
        await expect(
          controller.createPayment(owner, {
            expectedUserId: owner,
            type: 'PLAN',
            target: 'DAILY_FRESH',
            currency: 'RUB',
          }),
        ).rejects.toThrow('Оплата временно недоступна');
        expect(prisma.payment.create).not.toHaveBeenCalled();
        await expect(
          controller.robokassaResult(signed('synthetic-two')),
        ).rejects.toThrow('Оплата временно недоступна');
        untouched();
      },
    );
    it.each([
      [{ IsTest: '1' }, {}],
      [{ isTest: 1 }, {}],
      [{ ISTEST: '1' }, {}],
      [{ iStEsT: '1' }, {}],
      [{ IsTest: ['0', '1'] }, {}],
      [{ IsTest: '0', istest: '1' }, {}],
      [{ IsTest: '0' }, { isTest: '1' }],
      [{}, { iStEsT: '1' }],
      [{}, { 'IsTest[]': '1' }],
      [{}, { IsTest: 'true' }],
    ])(
      'live rejects test, duplicate or invalid markers even with a valid live signature %#',
      async (body, query) => {
        configure('0');
        await expect(
          controller.robokassaResult(
            { ...signed('production-two'), ...body },
            query,
          ),
        ).rejects.toThrow(BadRequestException);
        untouched();
      },
    );
    it.each([{}, { IsTest: '0' }])(
      'never authenticates a test signature in live mode %#',
      async (fields) => {
        configure('0');
        expect(
          await controller.robokassaResult({
            ...signed('synthetic-two', '390.00'),
            ...fields,
          }),
        ).toBe('bad sign');
        untouched();
      },
    );
    it.each([{}, { IsTest: '0' }, { istest: 0 }, { isTest: '' }])(
      'accepts a signed live response %#',
      async (fields) => {
        configure('0');
        expect(
          await controller.robokassaResult({
            ...signed('production-two'),
            ...fields,
          }),
        ).toBe('OK23');
        expect(prisma.user.update).toHaveBeenCalledTimes(1);
      },
    );
    it.each([{}, { IsTest: '1' }])(
      'isolated tests use only the test callback pair %#',
      async (fields) => {
        configure('1', 'test');
        expect(
          await controller.robokassaResult({
            ...signed('production-two'),
            ...fields,
          }),
        ).toBe('bad sign');
        untouched();
        expect(
          await controller.robokassaResult({
            ...signed('synthetic-two', '390.00'),
            ...fields,
          }),
        ).toBe('OK23');
        expect(prisma.user.update).toHaveBeenCalledTimes(1);
      },
    );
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
  it.each([
    ['0', 'robokassa-live'],
    ['1', 'robokassa-test'],
  ])(
    'labels confirmed Robokassa payment analytics for mode %s',
    async (mode, source) => {
      controller = new BillingController(prisma, robo, lava, {
        get: (key: string) => (key === 'ROBO_IS_TEST' ? mode : undefined),
      } as any);
      expect(await controller.robokassaResult(callback)).toBe('OK23');
      expect(prisma.productEvent.createMany).toHaveBeenCalledWith({
        data: [
          {
            name: 'PAYMENT_COMPLETED',
            source,
            userId: owner,
            entityId: order.id,
            dedupeKey: `payment:${order.id}`,
          },
        ],
        skipDuplicates: true,
      });
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: owner } }),
      );
    },
  );

  it('credits once when callbacks compete', async () => {
    let claimed = false;
    prisma.payment.findUnique.mockImplementation(async () => ({
      ...order,
      status: claimed ? 'SUCCESS' : 'PENDING',
    }));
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
    prisma.payment.findUnique.mockResolvedValue({
      ...order,
      status: 'SUCCESS',
    });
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
      await expect(
        controller.createPayment(owner, {
          expectedUserId: owner,
          type: 'PLAN',
          target,
          currency: 'USD',
        }),
      ).rejects.toThrow('Оплата тарифов в USD');
      expect(prisma.payment.create).not.toHaveBeenCalled();
      expect(lava.createInvoice).not.toHaveBeenCalled();
      expect(robo.generatePaymentUrl).not.toHaveBeenCalled();
    },
  );
  it('never falls back to the USD price for another currency', async () => {
    await expect(
      controller.createPayment(owner, {
        expectedUserId: owner,
        type: 'FUEL',
        target: '500',
        currency: 'EUR' as never,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.payment.create).not.toHaveBeenCalled();
    expect(lava.createInvoice).not.toHaveBeenCalled();
  });
  describe('Workshop sales and one-time settlement', () => {
    const offer = 'ce200000-0000-4000-8000-000000000022';
    const target = 'WORKSHOP_30D';
    const usd = {
      ...order,
      targetName: target,
      type: 'WORKSHOP',
      currency: 'USD',
      amount: 5,
      provider: 'LAVA',
      externalId: contractId,
    };
    const rub = { ...order, targetName: target, type: 'WORKSHOP', amount: 249 };
    const notification = {
      eventType: 'payment.success',
      contractId,
      status: 'completed',
      currency: 'USD',
      amount: 5,
    };
    const fullRefund = {
      event_type: 'refund.success',
      event_id: small,
      data: {
        refund_type: 'full',
        refund_id: large,
        parent_invoice_id: contractId,
        amount: 5,
        currency: 'USD',
      },
    };
    const buy = (currency: 'RUB' | 'USD') =>
      controller.createPayment(owner, {
        type: 'WORKSHOP',
        target,
        expectedUserId: owner,
        currency,
      });
    beforeEach(() => {
      settings.WORKSHOP_SALES_ENABLED = '1';
      settings.LAVA_OFFER_ID_WORKSHOP_30 = offer;
      prisma.payment.findUnique.mockResolvedValue(usd);
      prisma.workshopRefund = {
        findUnique: jest.fn().mockResolvedValue(null),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      };
      prisma.workshopPass = {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn(),
      };
      prisma.$queryRaw = jest
        .fn()
        .mockResolvedValue([{ start: new Date(1000), time: new Date(1000) }]);
      prisma.$executeRaw = jest.fn().mockResolvedValue(1);
    });
    it.each([undefined, '', '0', 'true', ' 1'])(
      'fails closed without explicit sales flag %#',
      async (flag) => {
        settings.WORKSHOP_SALES_ENABLED = flag;
        expect(controller.availability().workshop).toEqual({
          rub: null,
          usd: null,
          days: 30,
        });
        for (const c of ['RUB', 'USD'] as const)
          await expect(buy(c)).rejects.toThrow(BadRequestException);
        expect(prisma.payment.create).not.toHaveBeenCalled();
      },
    );
    it.each([
      'DAILY_FRESH',
      'PRO_STREAM',
      '500',
      '2000',
      'FUEL_USD_2000',
      'FUEL_USD_4000',
    ])('rejects offer aliases, including %s', async (sku) => {
      settings['LAVA_OFFER_ID_' + sku] = ' ' + offer.toUpperCase() + ' ';
      expect(controller.availability().workshop).toEqual({
        rub: 249,
        usd: null,
        days: 30,
      });
      await expect(buy('USD')).rejects.toThrow(BadRequestException);
      expect(prisma.payment.create).not.toHaveBeenCalled();
    });
    it('disables both duplicate active IDs and leaves the other currency independent', async () => {
      settings.LAVA_OFFER_ID_WORKSHOP_30 = large;
      expect(controller.availability()).toEqual({
        usdFuel: ['FUEL_USD_2000'],
        workshop: { rub: 249, usd: null, days: 30 },
      });
      settings.LAVA_OFFER_ID_WORKSHOP_30 = offer;
      robo.assertCheckoutReady.mockImplementation(() => {
        throw new Error('unavailable');
      });
      expect(controller.availability().workshop).toEqual({
        rub: null,
        usd: 5,
        days: 30,
      });
      await expect(buy('RUB')).rejects.toThrow();
      expect(prisma.payment.create).not.toHaveBeenCalled();
    });
    it.each([
      ['FUEL', target, 'USD'],
      ['FUEL', target, 'RUB'],
      ['PLAN', target, 'RUB'],
      ['WORKSHOP', '500', 'RUB'],
      ['WORKSHOP', 'FUEL_USD_2000', 'USD'],
      ['WORKSHOP', target, 'EUR'],
    ] as const)('rejects mixed product %s/%s/%s', async (type, t, currency) => {
      await expect(
        controller.createPayment(owner, {
          type,
          target: t,
          expectedUserId: owner,
          currency: currency as 'RUB' | 'USD',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.payment.create).not.toHaveBeenCalled();
    });
    it('links each invoice at the catalog price only, without granting on creation', async () => {
      expect(controller.availability()).toEqual({
        usdFuel: ['FUEL_USD_2000', 'FUEL_USD_4000'],
        workshop: { rub: 249, usd: 5, days: 30 },
      });
      prisma.payment.create
        .mockResolvedValueOnce(rub)
        .mockResolvedValueOnce(usd);
      await buy('RUB');
      await buy('USD');
      expect(robo.generatePaymentUrl).toHaveBeenCalledWith(
        owner,
        249,
        23,
        'BeRanked Мастерская — история версий на 30 дней',
        'owner@example.com',
      );
      expect(lava.createInvoice).toHaveBeenCalledWith(
        'owner@example.com',
        offer,
        5,
        'USD',
        'BeRanked Workshop 30 days',
      );
      for (const row of [usd, rub]) {
        expect(prisma.payment.create).toHaveBeenCalledWith({
          data: {
            amount: row.amount,
            currency: row.currency,
            provider: row.provider,
            userId: owner,
            type: 'WORKSHOP',
            targetName: target,
            status: 'PENDING',
          },
        });
      }
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
    it.each([usd, rub])(
      'honors previously issued $currency orders after sales stop, once',
      async (payment) => {
        settings.WORKSHOP_SALES_ENABLED = '0';
        settings.LAVA_OFFER_ID_WORKSHOP_30 = undefined;
        const send = () =>
          payment.provider === 'LAVA'
            ? controller.lavaWebhook(notification, basic)
            : controller.robokassaResult({ ...callback, OutSum: '249.00' });
        prisma.payment.findUnique
          .mockResolvedValueOnce(payment)
          .mockResolvedValue({ ...payment, status: 'SUCCESS' });
        await send();
        await send();
        expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
        expect(prisma.$executeRaw.mock.calls[0].slice(1, 5)).toEqual([
          new Date(1000),
          new Date(1000 + 720 * 3600000),
          payment.id,
          owner,
        ]);
        expect(prisma.productEvent.createMany).toHaveBeenCalledTimes(1);
        expect(prisma.productEvent.createMany).toHaveBeenCalledWith({
          data: [
            {
              name: 'PAYMENT_COMPLETED',
              source: payment.provider === 'LAVA' ? 'lava' : 'robokassa-live',
              userId: owner,
              entityId: payment.id,
              dedupeKey: 'payment:' + payment.id,
            },
          ],
          skipDuplicates: true,
        });
        expect(prisma.user.update).not.toHaveBeenCalled();
      },
    );
    it('rejects a matching provider amount if the stored SKU price is incorrect', async () => {
      prisma.payment.findUnique.mockResolvedValue({ ...usd, amount: 2.99 });
      await expect(
        controller.lavaWebhook({ ...notification, amount: 2.99 }, basic),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
    it('ignores ambiguous, partial and unconfirmed reversals', async () => {
      for (const body of [
        { ...fullRefund, eventType: 'payment.success' },
        { ...fullRefund, event_type: 'chargeback.initiated' },
        { ...fullRefund, data: { ...fullRefund.data, refund_type: 'partial' } },
      ]) {
        expect(await controller.lavaWebhook(body, basic)).toEqual({
          status: 'ignored',
        });
      }
      await expect(controller.lavaWebhook(fullRefund, 'bad')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
    it.each([
      { refund_id: 42 },
      { parent_invoice_id: small },
      { amount: 4.99 },
      { currency: 'RUB' },
    ])('checks full refund details %#', async (values) => {
      await expect(
        controller.lavaWebhook(
          { ...fullRefund, data: { ...fullRefund.data, ...values } },
          basic,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
    it('records an early full refund exactly once, blocking delayed success', async () => {
      await controller.lavaWebhook(fullRefund, basic);
      expect(prisma.workshopRefund.createMany).toHaveBeenCalledWith({
        data: [{ paymentId: usd.id, reference: 'LAVA:' + large }],
        skipDuplicates: true,
      });
      prisma.workshopRefund.findUnique.mockResolvedValue({
        reference: 'LAVA:' + large,
      });
      await controller.lavaWebhook(fullRefund, basic);
      await controller.lavaWebhook(notification, basic);
      expect(prisma.workshopRefund.createMany).toHaveBeenCalledTimes(1);
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(prisma.productEvent.createMany).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });
  describe('USD pack availability and checkout', () => {
    function buy(target: string) {
      return controller.createPayment(owner, {
        expectedUserId: owner,
        type: 'FUEL',
        target,
        currency: 'USD',
      });
    }
    function noCheckout() {
      expect(prisma.payment.create).not.toHaveBeenCalled();
      expect(lava.createInvoice).not.toHaveBeenCalled();
      expect(robo.generatePaymentUrl).not.toHaveBeenCalled();
    }
    it('exposes just SKU strings, without config, auth, invoice or analytics', () => {
      expect(controller.availability()).toEqual({
        workshop: { rub: null, usd: null, days: 30 },
        usdFuel: ['FUEL_USD_2000', 'FUEL_USD_4000'],
      });
      expect(lava.isAvailable.mock.calls).toEqual([
        [small, 5.96],
        [large, 7.98],
      ]);
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(prisma.productEvent.createMany).not.toHaveBeenCalled();
      noCheckout();
    });
    it.each([
      undefined,
      '',
      'not-an-id',
      '00000000-0000-0000-0000-000000000000',
      small + ' ',
    ])(
      'rejects incomplete or invalid config %# while an independent pack stays available',
      async (invalid) => {
        settings.LAVA_OFFER_ID_FUEL_USD_2000 = invalid;
        expect(controller.availability()).toEqual({
          workshop: { rub: null, usd: null, days: 30 },
          usdFuel: ['FUEL_USD_4000'],
        });
        await expect(buy('FUEL_USD_2000')).rejects.toThrow(BadRequestException);
        noCheckout();
      },
    );
    it.each(['DAILY_FRESH', 'PRO_STREAM', '500', '2000'])(
      'rejects aliases of legacy offer %s',
      async (suffix) => {
        settings['LAVA_OFFER_ID_' + suffix] = ' ' + large.toUpperCase() + ' ';
        expect(controller.availability()).toEqual({
          workshop: { rub: null, usd: null, days: 30 },
          usdFuel: ['FUEL_USD_2000'],
        });
        await expect(buy('FUEL_USD_4000')).rejects.toThrow(BadRequestException);
        noCheckout();
      },
    );
    it('blocks both duplicate IDs even with different casing', async () => {
      settings.LAVA_OFFER_ID_FUEL_USD_4000 = small.toUpperCase();
      expect(controller.availability()).toEqual({
        workshop: { rub: null, usd: null, days: 30 },
        usdFuel: [],
      });
      for (const key of ['FUEL_USD_2000', 'FUEL_USD_4000'])
        await expect(buy(key)).rejects.toThrow(BadRequestException);
      expect(lava.isAvailable).not.toHaveBeenCalled();
      noCheckout();
    });
    it('rechecks server readiness after a positive availability response', async () => {
      expect(controller.availability().usdFuel).toHaveLength(2);
      lava.isAvailable.mockImplementation(
        (id: string, amount: number) => id === large && amount === 7.98,
      );
      await expect(buy('FUEL_USD_2000')).rejects.toThrow(BadRequestException);
      expect(controller.availability()).toEqual({
        workshop: { rub: null, usd: null, days: 30 },
        usdFuel: ['FUEL_USD_4000'],
      });
      lava.isAvailable.mockReturnValue(false);
      expect(controller.availability()).toEqual({
        workshop: { rub: null, usd: null, days: 30 },
        usdFuel: [],
      });
      await expect(buy('FUEL_USD_4000')).rejects.toThrow(BadRequestException);
      noCheckout();
    });
    it.each([
      ['PLAN', 'FUEL_USD_2000', 'USD'],
      ['PLAN', 'FUEL_USD_4000', 'USD'],
      ['FUEL', 'FUEL_USD_2000', 'RUB'],
      ['FUEL', 'FUEL_USD_4000', 'RUB'],
      ['FUEL', '500', 'USD'],
      ['FUEL', '2000', 'USD'],
      ['FUEL', '4000', 'USD'],
      ['FUEL', 'FUEL_USD_2000', 'EUR'],
      ['FUEL', '__proto__', 'USD'],
      ['FUEL', 'constructor', 'RUB'],
      ['PLAN', '500', 'RUB'],
      ['FUEL', 'PRO_STREAM', 'USD'],
    ] as const)(
      'rejects %s %s %s before an order is created',
      async (type, target, currency) => {
        await expect(
          controller.createPayment(owner, {
            expectedUserId: owner,
            type,
            target,
            currency: currency as 'RUB' | 'USD',
          }),
        ).rejects.toThrow(BadRequestException);
        noCheckout();
      },
    );
    it.each([
      ['FUEL_USD_2000', 5.96, small],
      ['FUEL_USD_4000', 7.98, large],
    ] as const)(
      'persists %s and links only the configured contract',
      async (target, amount, offer) => {
        prisma.payment.create.mockImplementation(async ({ data }: any) => ({
          ...order,
          ...data,
        }));
        expect(await buy(target)).toEqual({ url: 'https://lava.top/pay' });
        expect(prisma.payment.create).toHaveBeenCalledWith({
          data: {
            amount,
            currency: 'USD',
            provider: 'LAVA',
            userId: owner,
            type: 'FUEL',
            targetName: target,
            status: 'PENDING',
          },
        });
        expect(lava.createInvoice).toHaveBeenCalledWith(
          'owner@example.com',
          offer,
          amount,
          'USD',
          target === 'FUEL_USD_2000'
            ? 'BeRanked Fuel USD 2000'
            : 'BeRanked Fuel USD 4000',
        );
        expect(prisma.payment.update).toHaveBeenCalledWith({
          where: { id: order.id },
          data: { externalId: contractId },
        });
        expect(prisma.user.update).not.toHaveBeenCalled();
        expect(prisma.productEvent.createMany).not.toHaveBeenCalled();
      },
    );
    it.each([
      ['PLAN', 'DAILY_FRESH', 390],
      ['PLAN', 'PRO_STREAM', 890],
      ['FUEL', '500', 149],
      ['FUEL', '2000', 390],
    ] as const)(
      'preserves %s %s via Robokassa only',
      async (type, target, amount) => {
        prisma.payment.create.mockImplementation(async ({ data }: any) => ({
          ...order,
          ...data,
        }));
        await controller.createPayment(owner, {
          expectedUserId: owner,
          type,
          target,
          currency: 'RUB',
        });
        expect(robo.generatePaymentUrl).toHaveBeenCalledWith(
          owner,
          amount,
          23,
          expect.any(String),
          'owner@example.com',
        );
        expect(lava.isAvailable).not.toHaveBeenCalled();
        expect(lava.createInvoice).not.toHaveBeenCalled();
      },
    );
    it('does not credit a failed checkout or send a completion event', async () => {
      lava.createInvoice.mockRejectedValue(new Error('invoice unavailable'));
      await expect(buy('FUEL_USD_4000')).rejects.toThrow(BadRequestException);
      expect(prisma.payment.update).toHaveBeenCalledWith({
        where: { id: order.id },
        data: { status: 'FAILED' },
      });
      expect(prisma.productEvent.createMany).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });
  describe('Successful one-off notifications only', () => {
    const paid = {
      ...order,
      provider: 'LAVA',
      type: 'FUEL',
      targetName: 'FUEL_USD_2000',
      externalId: contractId,
      currency: 'USD',
      amount: 5.96,
    };
    const success = {
      eventType: 'payment.success',
      contractId,
      status: 'completed',
      currency: 'USD',
      amount: 5.96,
      buyer: { email: 'other@example.com' },
    };
    function unchanged() {
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(prisma.productEvent.createMany).not.toHaveBeenCalled();
    }
    it.each([
      { status: 'success', invoiceId: contractId },
      { eventType: 'payment.success', status: undefined },
      { eventType: undefined },
      { status: 'failed' },
      { eventType: 'payment.failed' },
      { status: 'subscription-active' },
      { eventType: 'subscription.recurring.payment.success' },
      { status: 'subscription-failed' },
      { subscriptionId: contractId },
      { subscriptionStatus: 'active' },
      { periodicity: 'MONTHLY' },
      { subscription: {} },
      { contractType: 'SUBSCRIPTION_FIRST_INVOICE' },
      { type: 'SUBSCRIPTION_FIRST_INVOICE' },
      { parentContractId: contractId },
      { event_type: 'refund.success' },
      { event_type: 'chargeback.initiated' },
    ])('ignores a non-completion or ambiguous event %#', async (fields) => {
      expect(
        await controller.lavaWebhook({ ...success, ...fields }, basic),
      ).toEqual({ status: 'ignored' });
      expect(prisma.payment.findUnique).not.toHaveBeenCalled();
      unchanged();
    });
    it.each([
      { contractId: undefined, id: contractId },
      { contractId: undefined, invoiceId: contractId },
      { contractId: 'not-a-uuid' },
      { amount: 0 },
      { amount: 5.95 },
      { amount: '5.96USD' },
      { currency: 'EUR' },
      { currency: 'RUB' },
    ])('rejects incorrect invoice data %#', async (fields) => {
      prisma.payment.findUnique.mockResolvedValue(paid);
      await expect(
        controller.lavaWebhook({ ...success, ...fields }, basic),
      ).rejects.toThrow(BadRequestException);
      unchanged();
    });
    it.each([
      null,
      { ...paid, status: 'FAILED' },
      { ...paid, externalId: 'another' },
      { ...paid, provider: 'ROBOKASSA' },
      { ...paid, type: 'PLAN' },
      { ...paid, type: 'UNKNOWN' },
      { ...paid, targetName: 'constructor' },
      { ...paid, targetName: 'FUEL_USD_4000' },
    ])(
      'does not credit a failed, unknown or mismatched order %#',
      async (data) => {
        prisma.payment.findUnique.mockResolvedValue(data);
        await expect(controller.lavaWebhook(success, basic)).rejects.toThrow(
          BadRequestException,
        );
        unchanged();
      },
    );
    it.each(['Basic invalid', '', undefined])(
      'rejects missing or invalid Basic credentials %#',
      async (header) => {
        await expect(
          controller.lavaWebhook(success, header as string),
        ).rejects.toThrow(UnauthorizedException);
        expect(prisma.payment.findUnique).not.toHaveBeenCalled();
        unchanged();
      },
    );
    it.each([
      ['FUEL_USD_2000', 5.96, 2000, 'USD'],
      ['FUEL_USD_4000', 7.98, 4000, 'USD'],
      ['500', 1.49, 500, 'USD'],
      ['2000', 3.99, 2000, 'USD'],
      ['500', 1.49, 500, 'EUR'],
    ] as const)(
      'credits only the original %s order owner for %s / %s / %s',
      async (targetName, amount, tags, currency) => {
        lava.isAvailable.mockReturnValue(false);
        prisma.payment.findUnique.mockResolvedValue({
          ...paid,
          targetName,
          amount,
          currency,
        });
        await controller.lavaWebhook({ ...success, amount, currency }, basic);
        expect(prisma.payment.updateMany).toHaveBeenCalledWith({
          where: { id: paid.id, status: 'PENDING' },
          data: { status: 'SUCCESS', payerEmail: 'other@example.com' },
        });
        expect(prisma.user.update).toHaveBeenCalledWith({
          where: { id: owner },
          data: { tagBalance: { increment: tags } },
        });
        expect(prisma.productEvent.createMany).toHaveBeenCalledWith({
          data: [
            {
              name: 'PAYMENT_COMPLETED',
              source: 'lava',
              userId: owner,
              entityId: order.id,
              dedupeKey: 'payment:' + order.id,
            },
          ],
          skipDuplicates: true,
        });
      },
    );
    it('preserves previously linked one-time USD plans for the owner', async () => {
      prisma.payment.findUnique.mockResolvedValue({
        ...paid,
        type: 'PLAN',
        targetName: 'DAILY_FRESH',
        amount: 3.99,
      });
      await controller.lavaWebhook({ ...success, amount: 3.99 }, basic);
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: owner },
        data: {
          plan: 'DAILY_FRESH',
          planExpiresAt: expect.any(Date),
          tagBalance: { increment: 1500 },
        },
      });
    });
    it.each(['ROBOKASSA', 'LAVA'])(
      'refuses a concurrent failure for %s',
      async (provider) => {
        prisma.payment.findUnique
          .mockResolvedValueOnce(provider === 'LAVA' ? paid : order)
          .mockResolvedValue({ status: 'FAILED' });
        prisma.payment.updateMany.mockResolvedValue({ count: 0 });
        await expect(
          provider === 'LAVA'
            ? controller.lavaWebhook(success, basic)
            : controller.robokassaResult(callback),
        ).rejects.toThrow(BadRequestException);
        expect(prisma.payment.updateMany).toHaveBeenCalledTimes(1);
        unchanged();
      },
    );
    it('never restores a failed Robokassa order', async () => {
      prisma.payment.findUnique.mockResolvedValue({
        ...order,
        status: 'FAILED',
      });
      await expect(controller.robokassaResult(callback)).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
      unchanged();
    });
    it('credits once across 12 simultaneous Lava notifications and a later replay', async () => {
      let won = false;
      prisma.payment.findUnique.mockImplementation(async () => ({
        ...paid,
        status: won ? 'SUCCESS' : 'PENDING',
      }));
      prisma.payment.updateMany.mockImplementation(async ({ where }: any) => {
        if (won || where.status !== 'PENDING') return { count: 0 };
        won = true;
        return { count: 1 };
      });
      await Promise.all(
        Array.from({ length: 12 }, () =>
          controller.lavaWebhook(success, basic),
        ),
      );
      await controller.lavaWebhook(
        { ...success, buyer: { email: 'later@example.com' } },
        basic,
      );
      expect(prisma.user.update).toHaveBeenCalledTimes(1);
      expect(prisma.productEvent.createMany).toHaveBeenCalledTimes(1);
      expect(prisma.payment.updateMany).toHaveBeenLastCalledWith({
        where: { id: order.id, status: 'SUCCESS', payerEmail: null },
        data: { payerEmail: 'later@example.com' },
      });
    });
  });
});
