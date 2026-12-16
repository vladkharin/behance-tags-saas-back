import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isEmail, isUUID } from 'class-validator';
import axios from 'axios';

type InvoiceAmount = { currency?: unknown; amount?: unknown };
type CreationResponse = {
  id?: unknown;
  status?: unknown;
  paymentUrl?: unknown;
  amountTotal?: InvoiceAmount | null;
};
type DetailsResponse = {
  id?: unknown;
  type?: unknown;
  status?: unknown;
  product?: { name?: unknown };
  receipt?: InvoiceAmount;
};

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
    expectedProduct: string,
  ) {
    if (
      currency !== 'USD' ||
      !expectedProduct?.trim() ||
      !isEmail(email) ||
      !this.isAvailable(offerId, amount)
    ) {
      throw new ServiceUnavailableException('Оплата временно недоступна');
    }
    const options = {
      timeout: 8_000,
      maxRedirects: 0,
      headers: {
        Accept: 'application/json',
        'X-Api-Key': this.config.get<string>('LAVA_SECRET_KEY'),
      },
    };
    try {
      // Only API-priced offers. Never replay a POST after an uncertain result.
      const result = await axios.post<CreationResponse>(
        this.base + '/v3/invoice',
        {
          email,
          offerId,
          currency,
          periodicity: 'ONE_TIME',
          amount,
        },
        // Creation can exceed 6.5s, even for an unpaid one-time invoice.
        { ...options, timeout: 20_000 },
      );
      const { id, paymentUrl, status, amountTotal } = result.data ?? {};
      if (
        result.status !== 201 ||
        typeof id !== 'string' ||
        !isUUID(id) ||
        typeof status !== 'string' ||
        !['new', 'in-progress'].includes(status) ||
        (amountTotal != null &&
          (amountTotal.currency !== currency ||
            amountTotal.amount !== amount)) ||
        !validLink(paymentUrl)
      )
        throw new Error('Invalid invoice response');
      // Require independent receipt details, even if the POST included a total.
      // Never infer minor units or identify the buyer by the payer email.
      const invoice = await axios.get<DetailsResponse>(
        this.base + '/v2/invoices/' + id,
        options,
      );
      const details = invoice.data;
      if (
        invoice.status !== 200 ||
        details?.id !== id ||
        details.type !== 'INVOICE' ||
        details.product?.name !== expectedProduct ||
        typeof details.status !== 'string' ||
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
