import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';

@Injectable()
export class RobokassaService {
  private readonly logger = new Logger(RobokassaService.name);

  constructor(private config: ConfigService) {}

  private get isTest(): boolean {
    const mode = this.config.get<string>('ROBO_IS_TEST');
    if (mode === '0') return false;
    const env = this.config.get<string>('NODE_ENV') ?? process.env.NODE_ENV;
    if (
      mode === '1' &&
      process.env.NODE_ENV !== 'production' &&
      (env === 'test' || env === 'development')
    )
      return true;
    throw new ServiceUnavailableException('Оплата временно недоступна');
  }

  private credentials() {
    const test = this.isTest;
    const live1 = this.config.get<string>('ROBO_PASSWORD_1');
    const live2 = this.config.get<string>('ROBO_PASSWORD_2');
    const test1 = this.config.get<string>('ROBO_TEST_PASSWORD_1');
    const test2 = this.config.get<string>('ROBO_TEST_PASSWORD_2');
    const p1 = test ? test1 : live1;
    const p2 = test ? test2 : live2;
    const opposite = test ? [live1, live2] : [test1, test2];
    if (
      !p1?.trim() ||
      !p2?.trim() ||
      p1 === p2 ||
      opposite.includes(p1) ||
      opposite.includes(p2)
    )
      throw new ServiceUnavailableException('Оплата временно недоступна');
    return { test, p1, p2 };
  }

  // Check before allocating an order number. Do not expose credentials.
  assertCheckoutReady(): void {
    this.credentials();
    if (!this.config.get<string>('ROBO_MERCHANT_LOGIN')?.trim())
      throw new ServiceUnavailableException('Оплата временно недоступна');
  }

  acceptsResultMode(
    body: Record<string, unknown>,
    query: Record<string, unknown>,
  ): boolean {
    const test = this.isTest;
    // ResultURL does not require the marker. It may veto an inconsistent
    // notification, but must never choose the password used to verify it.
    const markers = [...Object.entries(body), ...Object.entries(query)].filter(
      ([name]) => /^istest(?:$|\[)/i.test(name),
    );
    if (!markers.length) return true;
    if (markers.length !== 1 || markers[0][0].toLowerCase() !== 'istest')
      return false;
    const value = markers[0][1];
    return test
      ? value === '1' || value === 1
      : value === '0' || value === 0 || value === '';
  }

  // Генерация ссылки на оплату
  generatePaymentUrl(
    userId: string,
    amount: number,
    invId: number,
    desc: string,
    email?: string,
  ) {
    const login = this.config.get<string>('ROBO_MERCHANT_LOGIN');
    const { test, p1 } = this.credentials();
    if (!login?.trim()) {
      throw new ServiceUnavailableException('Оплата временно недоступна');
    }

    const cents = Math.round(amount * 100);
    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      !Number.isSafeInteger(cents) ||
      cents <= 0 ||
      Math.abs(amount * 100 - cents) > 0.000001
    ) {
      throw new BadRequestException('Некорректная сумма платежа');
    }
    if (!desc.trim() || desc.length > 100) {
      throw new BadRequestException('Некорректное наименование услуги');
    }

    const outSum = amount.toFixed(2);
    const receipt = {
      items: [{ name: desc, quantity: 1, sum: Number(outSum), tax: 'none' }],
    };
    // Receipt is URL-encoded BEFORE signing, as in Robokassa's PHP example.
    // Omit sno so the merchant account's tax regime (including NPD) applies.
    const encodedReceipt = encodeURIComponent(JSON.stringify(receipt));
    const signatureSource = `${login}:${outSum}:${invId}:${encodedReceipt}:${p1}:shp_userId=${userId}`;
    const signature = crypto
      .createHash('md5')
      .update(signatureSource)
      .digest('hex');

    const params = new URLSearchParams({
      MerchantLogin: login,
      OutSum: outSum,
      InvId: String(invId),
      Description: desc,
      Receipt: encodedReceipt,
      SignatureValue: signature,
      shp_userId: userId,
    });
    if (test) params.set('IsTest', '1');
    if (email) params.set('Email', email);

    // Query serialization is the second encoding layer: %7B becomes %257B.
    // The gateway's query decoder recovers the exact Receipt used above.
    return `https://auth.robokassa.ru/Merchant/Index.aspx?${params.toString()}`;
  }

  // Проверка подписи ответа (Webhook)
  verifySignature(
    amount: string,
    invId: string,
    receivedSig: string,
    userId: string,
  ): boolean {
    const { p2 } = this.credentials();
    if (!receivedSig || !p2) {
      this.logger.error(
        '[Robokassa Webhook] Отсутствует подпись или пароль #2',
      );
      return false;
    }

    // Формула ответа (Result URL): OutSum:InvId:Pass2:shp_userId=...
    const signatureSource = `${amount}:${invId}:${p2}:shp_userId=${userId}`;
    const expectedSignature = crypto
      .createHash('md5')
      .update(signatureSource)
      .digest('hex')
      .toLowerCase();

    const expectedBuf = Buffer.from(expectedSignature);
    const receivedBuf = Buffer.from(receivedSig.toLowerCase());

    if (expectedBuf.length !== receivedBuf.length) {
      this.logger.error('[Robokassa Webhook] ❌ Неверная длина подписи');
      return false;
    }

    const isValid = crypto.timingSafeEqual(expectedBuf, receivedBuf);

    if (isValid) {
      this.logger.log(`[Robokassa Webhook] ✅ Подпись верна!`);
    } else {
      this.logger.error(
        `[Robokassa Webhook] ❌ ОШИБКА ПОДПИСИ! Проверьте Password #2`,
      );
    }

    return isValid;
  }
}
