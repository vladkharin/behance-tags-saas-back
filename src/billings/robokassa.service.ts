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

  private get isTest() {
    return this.config.get<string>('ROBO_IS_TEST') === '1';
  }

  private get passwords() {
    const p1 = this.isTest
      ? this.config.get<string>('ROBO_TEST_PASSWORD_1')
      : this.config.get<string>('ROBO_PASSWORD_1');
    const p2 = this.isTest
      ? this.config.get<string>('ROBO_TEST_PASSWORD_2')
      : this.config.get<string>('ROBO_PASSWORD_2');

    return { p1, p2 };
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
    const { p1, p2 } = this.passwords;
    if (!login || !p1 || !p2) {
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

    this.logger.log(
      `[Robokassa] Генерирую ссылку для User: ${userId}, InvId: ${invId}`,
    );

    const params = new URLSearchParams({
      MerchantLogin: login,
      OutSum: outSum,
      InvId: String(invId),
      Description: desc,
      Receipt: encodedReceipt,
      SignatureValue: signature,
      shp_userId: userId,
    });
    if (this.isTest) params.set('isTest', '1');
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
    const { p2 } = this.passwords;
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
