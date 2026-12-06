import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';

@Injectable()
export class LavaService {
  private readonly logger = new Logger(LavaService.name);

  // URL из твоего Сваггера
  private readonly apiUrl = 'https://gate.lava.top/api/v3/invoice';

  constructor(private config: ConfigService) {}

  // src/billing/lava.service.ts

  async createInvoice(
    email: string,
    offerId: string,
    amount: number,
    currency: string,
  ) {
    const apiKey = this.config.get('LAVA_SECRET_KEY');
    if (
      !apiKey ||
      !offerId ||
      !this.config.get('LAVA_WEBHOOK_LOGIN') ||
      !this.config.get('LAVA_WEBHOOK_PASSWORD')
    ) {
      throw new ServiceUnavailableException('Оплата временно недоступна');
    }

    const requestData = {
      email: email,
      offerId: offerId,
      currency: currency,
      periodicity: 'ONE_TIME',
      amount: amount,
    };

    try {
      const response = await axios.post(this.apiUrl, requestData, {
        timeout: 15000,
        headers: {
          Accept: 'application/json',
          'X-Api-Key': apiKey,
          'Content-Type': 'application/json',
        },
      });

      const paymentUrl = response.data.paymentUrl;
      const id = response.data.id;
      if (typeof paymentUrl !== 'string' || typeof id !== 'string' || !id) {
        throw new Error('Lava не вернула ID счета и ссылку на оплату');
      }
      return { id, url: paymentUrl };
    } catch (error) {
      this.logger.error('[Lava API v3] Не удалось создать счёт');
      throw error;
    }
  }
}
