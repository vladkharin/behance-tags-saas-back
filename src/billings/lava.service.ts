import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isEmail, isUUID } from 'class-validator';
import axios from 'axios';

function validLink(value: unknown): value is string {
  if (typeof value !== 'string' || value !== value.trim()) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      (url.hostname === 'lava.top' || url.hostname.endsWith('.lava.top')) &&
      !url.port &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

@Injectable()
export class LavaService {
  private readonly logger = new Logger(LavaService.name);
  private readonly base = 'https://gate.lava.top/api';
  constructor(private config: ConfigService) {}

  isAvailable(offerId: string, amount: number): boolean {
    // Limits for one-time USD offers with a price set by API (Lava FAQ 83555).
    return (
      isUUID(offerId) &&
      Number.isFinite(amount) &&
      amount >= 5 &&
      amount <= 10000 &&
      Math.round(amount * 100) / 100 === amount &&
      ['LAVA_SECRET_KEY', 'LAVA_WEBHOOK_LOGIN', 'LAVA_WEBHOOK_PASSWORD'].every(
        (key) => Boolean(this.config.get<string>(key)?.trim()),
      )
    );
  }

  async createInvoice(
    email: string,
    offerId: string,
    amount: number,
    currency: string,
  ) {
    if (
      currency !== 'USD' ||
      !isEmail(email) ||
      !this.isAvailable(offerId, amount)
    ) {
      throw new ServiceUnavailableException('Оплата временно недоступна');
    }
    const options = {
      timeout: 6500,
      maxRedirects: 0,
      headers: {
        Accept: 'application/json',
        'X-Api-Key': this.config.get<string>('LAVA_SECRET_KEY'),
      },
    };
    try {
      // Only API-priced offers. Never replay a POST after an uncertain result.
      const result = await axios.post(
        this.base + '/v3/invoice',
        {
          email,
          offerId,
          currency,
          periodicity: 'ONE_TIME',
          amount,
        },
        options,
      );
      const { id, paymentUrl, status } = result.data ?? {};
      if (
        result.status !== 201 ||
        !isUUID(id) ||
        !['new', 'in-progress'].includes(status) ||
        !validLink(paymentUrl)
      )
        throw new Error('Invalid invoice response');
      // amountTotal in v3 is an integer with no specified unit. The v2 receipt
      // identifies the actual purchase in the order currency, separate from fees.
      const invoice = await axios.get(
        this.base + '/v2/invoices/' + id,
        options,
      );
      const details = invoice.data;
      if (
        invoice.status !== 200 ||
        details?.id !== id ||
        details.type !== 'INVOICE' ||
        !['NEW', 'IN_PROGRESS'].includes(details.status) ||
        details.receipt?.amount !== amount ||
        details.receipt?.currency !== currency
      )
        throw new Error('Unconfirmed price or contract');
      return { id, url: paymentUrl };
    } catch {
      this.logger.error('[Lava API] Не удалось проверить счёт');
      // Never pass through provider errors carrying credentials or buyer data.
      throw new ServiceUnavailableException(
        'Не удалось проверить счёт Lava.top',
      );
    }
  }
}
