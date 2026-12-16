import { Test, TestingModule } from '@nestjs/testing';
import { RobokassaService } from './robokassa.service';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { WORKSHOP } from './workshop';
import { FUEL_CONFIG, PLANS_CONFIG } from './billing.constants';

describe('RobokassaService', () => {
  let service: RobokassaService;
  let config: { get: jest.Mock<string | undefined, [string]> };

  beforeEach(async () => {
    config = {
      get: jest.fn((key: string) => {
        const values: Record<string, string> = {
          ROBO_MERCHANT_LOGIN: 'test_merchant',
          ROBO_PASSWORD_1: 'pass1',
          ROBO_PASSWORD_2: 'pass2',
          ROBO_IS_TEST: '0',
        };
        return values[key];
      }),
    };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RobokassaService,
        {
          provide: ConfigService,
          useValue: config,
        },
      ],
    }).compile();

    service = module.get<RobokassaService>(RobokassaService);
  });

  function override(values: Record<string, string | undefined>) {
    const configured = config.get.getMockImplementation()!;
    config.get.mockImplementation((key) =>
      Object.hasOwn(values, key) ? values[key] : configured(key),
    );
  }
  const testPasswords = {
    ROBO_TEST_PASSWORD_1: 'test-pass1',
    ROBO_TEST_PASSWORD_2: 'test-pass2',
  };

  interface FiscalReceipt {
    items: Array<{ name: string; quantity: number; sum: number; tax: string }>;
  }
  const decodeReceipt = (value: string): FiscalReceipt =>
    JSON.parse(decodeURIComponent(value)) as FiscalReceipt;

  describe('Fiscal receipt at invoice creation', () => {
    const products = [
      {
        key: WORKSHOP.targetName,
        config: { priceRub: WORKSHOP.price.RUB, label: WORKSHOP.label },
        price: '249.00',
        name: 'BeRanked Мастерская — история версий на 30 дней',
      },
      {
        key: 'DAILY_FRESH',
        config: PLANS_CONFIG.DAILY_FRESH,
        price: '390.00',
        name: 'BeRanked Daily Fresh - доступ на 30 дней',
      },
      {
        key: 'PRO_STREAM',
        config: PLANS_CONFIG.PRO_STREAM,
        price: '890.00',
        name: 'BeRanked Pro Stream - доступ на 30 дней',
      },
      {
        key: '500',
        config: FUEL_CONFIG['500'],
        price: '149.00',
        name: 'BeRanked Fuel - 500 проверок тегов',
      },
      {
        key: '2000',
        config: FUEL_CONFIG['2000'],
        price: '390.00',
        name: 'BeRanked Fuel - 2000 проверок тегов',
      },
    ];

    // Reconstruct the provider's signature from the transmitted parameters,
    // not from the service's receipt builder or implementation variables.
    const signQuery = (params: URLSearchParams, password = 'pass1') =>
      crypto
        .createHash('md5')
        .update(
          `${params.get('MerchantLogin')}:${params.get('OutSum')}:${params.get('InvId')}:${params.get('Receipt')}:${password}:shp_userId=${params.get('shp_userId')}`,
        )
        .digest('hex');

    it.each(products)(
      'includes a complete signed receipt for $key',
      ({ config: product, price, name }) => {
        const url = new URL(
          service.generatePaymentUrl(
            'invoice-owner',
            product.priceRub,
            124,
            product.label,
            'owner@example.test',
          ),
        );
        expect(url.origin + url.pathname).toBe(
          'https://auth.robokassa.ru/Merchant/Index.aspx',
        );
        const params = url.searchParams; // HTTP query decoding removes the transport layer.
        expect(params.get('OutSum')).toBe(price);
        expect(params.get('InvId')).toBe('124');
        expect(params.get('shp_userId')).toBe('invoice-owner');
        expect(params.get('Email')).toBe('owner@example.test');
        expect(params.get('Description')).toBe(name);
        const encodedReceipt = params.get('Receipt')!;
        expect(encodedReceipt).toMatch(/^%7B%22items%22/);
        expect(url.search).toContain('Receipt=%257B%2522items%2522');
        const receipt = decodeReceipt(encodedReceipt);
        expect(receipt).toEqual({
          items: [{ name, quantity: 1, sum: Number(price), tax: 'none' }],
        });
        expect(receipt).not.toHaveProperty('sno');
        expect(name.length).toBeLessThanOrEqual(100); // Description is stricter than Receipt's 128.
        expect(params.get('SignatureValue')).toBe(signQuery(params));
        expect(
          [...params.keys()].some((key) => key.toLowerCase() === 'istest'),
        ).toBe(false);
        expect(params.has('IsWithoutFreeSale')).toBe(false);
      },
    );

    it('matches the encoded Receipt shown in the official PHP POST example', () => {
      const encoded =
        '%7B%22items%22%3A%5B%7B%22name%22%3A%22product%22%2C%22quantity%22%3A1%2C%22sum%22%3A8.96%2C%22tax%22%3A%22none%22%7D%5D%7D';
      const params = new URL(
        service.generatePaymentUrl('owner-1', 8.96, 12345, 'product'),
      ).searchParams;
      expect(params.get('Receipt')).toBe(encoded);
      expect(params.get('OutSum')).toBe('8.96');
      expect(params.get('SignatureValue')).toBe(
        crypto
          .createHash('md5')
          .update(
            `test_merchant:8.96:12345:${encoded}:pass1:shp_userId=owner-1`,
          )
          .digest('hex'),
      );
      // Signing raw JSON or the twice-encoded query component is not equivalent.
      const raw = decodeURIComponent(encoded);
      expect(params.get('SignatureValue')).not.toBe(
        crypto
          .createHash('md5')
          .update(`test_merchant:8.96:12345:${raw}:pass1:shp_userId=owner-1`)
          .digest('hex'),
      );
      expect(params.get('SignatureValue')).not.toBe(
        crypto
          .createHash('md5')
          .update(
            `test_merchant:8.96:12345:${encodeURIComponent(encoded)}:pass1:shp_userId=owner-1`,
          )
          .digest('hex'),
      );
    });

    it('keeps the order owner and contact intact through query encoding', () => {
      const owner = 'owner/with?reserved&characters=1';
      const params = new URL(
        service.generatePaymentUrl(
          owner,
          149.25,
          125,
          'Тестовая услуга',
          'test+receipt@example.test',
        ),
      ).searchParams;
      expect(params.get('shp_userId')).toBe(owner);
      expect(params.get('Email')).toBe('test+receipt@example.test');
      expect(params.get('OutSum')).toBe('149.25');
      expect(decodeReceipt(params.get('Receipt')!).items[0].sum).toBe(149.25);
      expect(params.get('SignatureValue')).toBe(signQuery(params));
    });

    it('binds the signature to the receipt contents and order owner', () => {
      const params = new URL(
        service.generatePaymentUrl(
          'owner-1',
          390,
          125,
          PLANS_CONFIG.DAILY_FRESH.label,
        ),
      ).searchParams;
      const original = params.get('SignatureValue');
      const receipt = decodeReceipt(params.get('Receipt')!);
      receipt.items[0].sum = 1;
      params.set('Receipt', encodeURIComponent(JSON.stringify(receipt)));
      expect(signQuery(params)).not.toBe(original);
      const ownerParams = new URL(
        service.generatePaymentUrl(
          'owner-1',
          390,
          125,
          PLANS_CONFIG.DAILY_FRESH.label,
        ),
      ).searchParams;
      ownerParams.set('shp_userId', 'owner-2');
      expect(signQuery(ownerParams)).not.toBe(original);
    });

    it.each(products)(
      'uses exactly IsTest=1 and signs the itemized test receipt for $key',
      ({ config: product, price, name }) => {
        override({ ...testPasswords, ROBO_IS_TEST: '1' });
        const params = new URL(
          service.generatePaymentUrl(
            'test-owner',
            product.priceRub,
            126,
            product.label,
            'payer@example.test',
          ),
        ).searchParams;
        expect(
          [...params.entries()].filter(
            ([key]) => key.toLowerCase() === 'istest',
          ),
        ).toEqual([['IsTest', '1']]);
        expect(params.get('OutSum')).toBe(price);
        expect(params.get('Email')).toBe('payer@example.test');
        expect(decodeReceipt(params.get('Receipt')!)).toEqual({
          items: [{ name, quantity: 1, sum: Number(price), tax: 'none' }],
        });
        expect(params.get('SignatureValue')).toBe(
          signQuery(params, 'test-pass1'),
        );
        expect(params.get('SignatureValue')).not.toBe(
          signQuery(params, 'pass1'),
        );
      },
    );

    it('allows isolated testing without any live passwords', () => {
      override({
        ...testPasswords,
        ROBO_IS_TEST: '1',
        ROBO_PASSWORD_1: undefined,
        ROBO_PASSWORD_2: undefined,
      });
      const params = new URL(
        service.generatePaymentUrl('owner', 149, 128, 'Test'),
      ).searchParams;
      expect(params.get('IsTest')).toBe('1');
      expect(params.get('SignatureValue')).toBe(
        signQuery(params, 'test-pass1'),
      );
    });

    it.each(['', undefined, 'true', 'false', '2', '1 ', ' 0'])(
      'does not infer a mode from %s',
      (mode) => {
        override({ ...testPasswords, ROBO_IS_TEST: mode });
        expect(() =>
          service.generatePaymentUrl('owner', 390, 1, 'Plan'),
        ).toThrow('Оплата временно недоступна');
        expect(() =>
          service.verifySignature('390', '1', 'sig', 'owner'),
        ).toThrow('Оплата временно недоступна');
      },
    );

    it.each([
      { ROBO_TEST_PASSWORD_1: undefined },
      { ROBO_TEST_PASSWORD_2: '' },
      { ROBO_TEST_PASSWORD_1: 'pass1' },
      { ROBO_TEST_PASSWORD_1: 'pass2' },
      { ROBO_TEST_PASSWORD_2: 'pass1' },
      { ROBO_TEST_PASSWORD_2: 'pass2' },
      { ROBO_TEST_PASSWORD_2: 'test-pass1' },
      { NODE_ENV: 'production' },
      { NODE_ENV: 'unknown' },
    ])(
      'requires an isolated environment and a separate test pair %#',
      (changes) => {
        override({ ...testPasswords, ROBO_IS_TEST: '1', ...changes });
        expect(() =>
          service.generatePaymentUrl('owner', 390, 1, 'Plan'),
        ).toThrow('Оплата временно недоступна');
        expect(() =>
          service.verifySignature('390', '1', 'sig', 'owner'),
        ).toThrow('Оплата временно недоступна');
      },
    );

    it('forbids testing in a production process even if config claims a test environment', () => {
      const previous = process.env.NODE_ENV;
      try {
        process.env.NODE_ENV = 'production';
        override({ ...testPasswords, ROBO_IS_TEST: '1', NODE_ENV: 'test' });
        expect(() =>
          service.generatePaymentUrl('owner', 390, 1, 'Plan'),
        ).toThrow('Оплата временно недоступна');
        expect(() =>
          service.verifySignature('390', '1', 'sig', 'owner'),
        ).toThrow('Оплата временно недоступна');
      } finally {
        if (previous === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previous;
      }
    });

    it('does not let a live store load a callback key reused for tests', () => {
      override({ ...testPasswords, ROBO_TEST_PASSWORD_2: 'pass2' });
      expect(() => service.assertCheckoutReady()).toThrow(
        'Оплата временно недоступна',
      );
      expect(() => service.verifySignature('390', '1', 'sig', 'owner')).toThrow(
        'Оплата временно недоступна',
      );
    });

    it.each([NaN, Infinity, -1, 0, 1e-9, 3.999])(
      'rejects invalid monetary amount %s before producing a gateway URL',
      (amount) => {
        expect(() =>
          service.generatePaymentUrl('owner-1', amount, 127, 'Услуга'),
        ).toThrow('Некорректная сумма платежа');
      },
    );

    it('rejects a name longer than the payment Description limit', () => {
      expect(() =>
        service.generatePaymentUrl('owner-1', 390, 128, 'я'.repeat(101)),
      ).toThrow('Некорректное наименование услуги');
    });
  });

  describe('Signature Verification', () => {
    it('does not generate a payment URL without configured credentials', () => {
      config.get.mockReturnValue(undefined);
      expect(() =>
        service.generatePaymentUrl('user-1', 390, 1, 'Plan'),
      ).toThrow('Оплата временно недоступна');
    });
    it('rejects invoice creation when callback password is missing', () => {
      const configured = config.get.getMockImplementation()!;
      config.get.mockImplementation((key: string) =>
        key === 'ROBO_PASSWORD_2' ? undefined : configured(key),
      );
      expect(() =>
        service.generatePaymentUrl('user-1', 390, 1, 'Plan'),
      ).toThrow('Оплата временно недоступна');
    });
    it('verifies valid Robokassa signature using timingSafeEqual', () => {
      const amount = '890';
      const invId = '123';
      const userId = 'user-456';
      const pass2 = 'pass2';

      const validSig = crypto
        .createHash('md5')
        .update(`${amount}:${invId}:${pass2}:shp_userId=${userId}`)
        .digest('hex');

      const isValid = service.verifySignature(amount, invId, validSig, userId);
      expect(isValid).toBe(true);
    });

    it('rejects tampered Robokassa signature', () => {
      const isValid = service.verifySignature(
        '890',
        '123',
        'invalid_signature_hash',
        'user-456',
      );
      expect(isValid).toBe(false);
    });
  });
});
