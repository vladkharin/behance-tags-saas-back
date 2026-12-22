import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Post,
  Query,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Payment, Plan } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { isEmail, isUUID } from 'class-validator';
import * as crypto from 'crypto';
import { RobokassaService } from './robokassa.service';
import {
  PLANS_CONFIG,
  FUEL_CONFIG,
  USD_FUEL_CONFIG,
} from './billing.constants';
import { PrismaService } from '../prisma/prisma.service';
import { LavaService } from './lava.service';
import {
  WORKSHOP,
  assertWorkshopPayment,
  grantWorkshop,
  reverseWorkshop,
} from './workshop';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/user.decorator';
import { CreatePaymentDto } from './dto/billing.dto';

// Existing RUB products also identify previously issued foreign invoices.
// Only resolve own properties, even if a stored row is malformed.
function catalogEntry(type: string, target: string) {
  const catalog =
    type === 'PLAN' ? PLANS_CONFIG : type === 'FUEL' ? FUEL_CONFIG : undefined;
  return catalog && Object.hasOwn(catalog, target)
    ? catalog[target]
    : undefined;
}

@Controller('billing')
export class BillingController {
  constructor(
    private prisma: PrismaService,
    private robokassa: RobokassaService,
    private lavatop: LavaService,
    private configService: ConfigService,
  ) {}

  private get workshopSales() {
    return this.configService.get<string>('WORKSHOP_SALES_ENABLED') === '1';
  }

  private availableUsdOffers() {
    // Compare every configured ID before filtering on price or readiness.
    // Two aliases must disable both offers, even if only one would be ready.
    const normalized = (id: unknown) =>
      typeof id === 'string' ? id.trim().toLowerCase() : '';
    const legacy = new Set(
      [...Object.values(PLANS_CONFIG), ...Object.values(FUEL_CONFIG)].map(
        ({ envOfferKey }) => normalized(this.configService.get(envOfferKey)),
      ),
    );
    const offers = [
      ...USD_FUEL_CONFIG,
      {
        target: WORKSHOP.targetName,
        envOfferKey: WORKSHOP.envOfferKey,
        priceUsd: WORKSHOP.price.USD,
      } as const,
    ].map((sku) => ({
      ...sku,
      offerId: this.configService.get<string>(sku.envOfferKey) ?? '',
    }));
    return offers.filter(({ offerId, priceUsd, target }) => {
      const key = normalized(offerId);
      return (
        (target !== WORKSHOP.targetName || this.workshopSales) &&
        isUUID(offerId) &&
        !/^(?:0{8}-0{4}-0{4}-0{4}-0{12}|f{8}-f{4}-f{4}-f{4}-f{12})$/.test(
          key,
        ) &&
        !legacy.has(key) &&
        offers.filter((other) => normalized(other.offerId) === key).length ===
          1 &&
        this.lavatop.isAvailable(offerId, priceUsd)
      );
    });
  }

  @Get('availability')
  @Header('Cache-Control', 'no-store')
  availability() {
    const offers = this.availableUsdOffers();
    let rub: number | null = null;
    if (this.workshopSales) {
      try {
        this.robokassa.assertCheckoutReady();
        rub = WORKSHOP.price.RUB;
      } catch {
        // One unavailable provider does not suppress independent offers.
      }
    }
    return {
      usdFuel: offers
        .filter((o) => o.target !== WORKSHOP.targetName)
        .map(({ target }) => target),
      workshop: {
        rub,
        usd: offers.some((o) => o.target === WORKSHOP.targetName)
          ? WORKSHOP.price.USD
          : null,
        days: WORKSHOP.days,
      },
    };
  }

  private checkout({ type, target, currency }: CreatePaymentDto) {
    if (type === WORKSHOP.type) {
      if (target !== WORKSHOP.targetName || !this.workshopSales)
        throw new BadRequestException('Мастерская временно недоступна.');
      if (currency === 'RUB') {
        this.robokassa.assertCheckoutReady();
        return {
          provider: 'ROBOKASSA' as const,
          amount: WORKSHOP.price.RUB,
          label: WORKSHOP.label,
        };
      }
      const offer =
        currency === 'USD' &&
        this.availableUsdOffers().find((o) => o.target === WORKSHOP.targetName);
      if (!offer)
        throw new BadRequestException(
          'Оплата Мастерской в этой валюте недоступна.',
        );
      return {
        provider: 'LAVA' as const,
        amount: WORKSHOP.price.USD,
        offerId: offer.offerId,
        expectedProduct: WORKSHOP.product,
      };
    }
    if (currency === 'USD') {
      if (type === 'PLAN') {
        throw new BadRequestException(
          'Оплата тарифов в USD временно недоступна. Выберите RUB и подтвердите сумму заново.',
        );
      }
      const pack =
        type === 'FUEL' &&
        this.availableUsdOffers().find((item) => item.target === target);
      if (!pack || pack.target === WORKSHOP.targetName)
        throw new BadRequestException(
          'Пакет в USD недоступен. Обновите список пакетов.',
        );
      return {
        provider: 'LAVA' as const,
        amount: pack.priceUsd,
        offerId: pack.offerId,
        expectedProduct: `BeRanked Fuel USD ${pack.tags}`,
      };
    }
    if (currency !== 'RUB')
      throw new BadRequestException('Нет цены для выбранной валюты');
    const config = catalogEntry(type, target);
    if (!config) throw new BadRequestException('Неверный тариф или пакет');
    this.robokassa.assertCheckoutReady();
    return {
      provider: 'ROBOKASSA' as const,
      amount: config.priceRub,
      label: config.label,
    };
  }

  @UseGuards(JwtAuthGuard)
  @Post('create-payment')
  async createPayment(
    @CurrentUser('id') userId: string,
    @Body() dto: CreatePaymentDto,
  ) {
    if (!dto.expectedUserId || dto.expectedUserId !== userId) {
      throw new ConflictException(
        'Аккаунт изменился. Проверьте получателя и подтвердите оплату заново.',
      );
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BadRequestException('Пользователь не найден');
    if (!user.isEmailVerified)
      throw new BadRequestException('Сначала подтвердите почту');
    const { target, type, currency } = dto;
    const checkout = this.checkout(dto);
    const payment = await this.prisma.payment.create({
      data: {
        userId: user.id,
        amount: checkout.amount,
        currency,
        provider: checkout.provider,
        type,
        targetName: target,
        status: 'PENDING',
      },
    });
    if (checkout.provider === 'ROBOKASSA') {
      try {
        return {
          url: this.robokassa.generatePaymentUrl(
            user.id,
            payment.amount,
            payment.orderNumber,
            checkout.label,
            user.email,
          ),
        };
      } catch (error) {
        await this.prisma.payment.update({
          where: { id: payment.id },
          data: { status: 'FAILED' },
        });
        throw error;
      }
    }
    try {
      const invoice = await this.lavatop.createInvoice(
        user.email,
        checkout.offerId,
        payment.amount,
        currency,
        checkout.expectedProduct,
      );
      if (typeof invoice.id !== 'string' || !isUUID(invoice.id))
        throw new BadRequestException('Некорректный счёт');
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { externalId: invoice.id },
      });
      return { url: invoice.url };
    } catch {
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'FAILED' },
      });
      throw new BadRequestException('Ошибка создания счета в Lava.top');
    }
  }

  private payerEmail(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const email = value.trim().toLowerCase();
    return email.length <= 320 && isEmail(email) ? email : undefined;
  }

  private checkAmount(payment: Payment, amount: unknown, currency: string) {
    if (
      (typeof amount !== 'number' && typeof amount !== 'string') ||
      !/^\d+(?:\.\d{1,6})?$/.test(String(amount)) ||
      !Number.isFinite(Number(amount)) ||
      Number(amount) <= 0 ||
      Number(amount) !== payment.amount ||
      currency !== payment.currency
    ) {
      throw new BadRequestException('Сумма или валюта не совпадает с заказом');
    }
  }

  private async settlePayment(payment: Payment, payerEmail?: string) {
    if (payment.status !== 'PENDING' && payment.status !== 'SUCCESS')
      throw new BadRequestException('Недействительный заказ');
    const pack = USD_FUEL_CONFIG.find(
      ({ target }) => payment.targetName === target,
    );
    if (
      pack &&
      (payment.type !== 'FUEL' ||
        payment.provider !== 'LAVA' ||
        payment.currency !== 'USD' ||
        payment.amount !== pack.priceUsd)
    )
      throw new BadRequestException('Неверные параметры пакета');
    // Already linked invoices remain payable if an offer is later disabled.
    const config = pack ?? catalogEntry(payment.type, payment.targetName);
    const workshop = payment.type === WORKSHOP.type;
    if (workshop) assertWorkshopPayment(payment);
    else if (!config)
      throw new BadRequestException('Неизвестный продукт заказа');
    await this.prisma.$transaction(async (tx) => {
      // Only the winner of the conditional row update credits the immutable order owner.
      const claimed =
        payment.status === 'PENDING'
          ? await tx.payment.updateMany({
              where: { id: payment.id, status: 'PENDING' },
              data: { status: 'SUCCESS', payerEmail },
            })
          : null;
      if (!claimed?.count) {
        // The winner might be a concurrent confirmation or a failed setup.
        const current = await tx.payment.findUnique({
          where: { id: payment.id },
          select: { status: true },
        });
        if (current?.status !== 'SUCCESS')
          throw new BadRequestException('Недействительный заказ');
        if (payerEmail)
          await tx.payment.updateMany({
            where: { id: payment.id, status: 'SUCCESS', payerEmail: null },
            data: { payerEmail },
          });
        return;
      }
      // A verified full refund can be delivered before the success callback.
      // The payment row lock also serializes refund and settlement for this ID.
      if (
        workshop &&
        (await tx.workshopRefund.findUnique({
          where: { paymentId: payment.id },
        }))
      )
        return;
      await tx.productEvent.createMany({
        data: [
          {
            name: 'PAYMENT_COMPLETED',
            source:
              payment.provider === 'ROBOKASSA'
                ? this.configService.get<string>('ROBO_IS_TEST') === '1'
                  ? 'robokassa-test'
                  : 'robokassa-live'
                : 'lava',
            userId: payment.userId,
            entityId: payment.id,
            dedupeKey: `payment:${payment.id}`,
          },
        ],
        skipDuplicates: true,
      });
      if (!config) return grantWorkshop(tx, payment);
      // Different orders can settle concurrently. Lock the owner before
      // reading the remaining time, just as for workshop passes.
      let planExpiresAt: Date | undefined;
      if (payment.type === 'PLAN') {
        const [owner] = await tx.$queryRaw<
          { plan: Plan; planExpiresAt: Date | null }[]
        >`SELECT plan, "planExpiresAt" FROM "User" WHERE id = ${payment.userId} FOR NO KEY UPDATE`;
        if (!owner) throw new BadRequestException('Аккаунт не найден');
        const expiry =
          owner.plan === payment.targetName
            ? (owner.planExpiresAt?.getTime() ?? 0)
            : 0;
        planExpiresAt = new Date(Math.max(Date.now(), expiry) + 30 * 86400000);
      }
      await tx.user.update({
        where: { id: payment.userId },
        data: {
          tagBalance: { increment: config.tags },
          ...(payment.type === 'PLAN'
            ? {
                plan: payment.targetName as Plan,
                planExpiresAt,
              }
            : {}),
        },
      });
    });
  }

  @Post('robokassa/result')
  @HttpCode(200)
  async robokassaResult(
    @Body() body: Record<string, unknown>,
    @Query() query: Record<string, unknown> = {},
  ) {
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      !this.robokassa.acceptsResultMode(body, query)
    )
      throw new BadRequestException('Некорректное уведомление');
    const { OutSum, InvId, SignatureValue, shp_userId } = body;
    if (
      typeof SignatureValue !== 'string' ||
      typeof shp_userId !== 'string' ||
      (typeof InvId !== 'string' && typeof InvId !== 'number') ||
      !/^\d+$/.test(String(InvId)) ||
      !Number.isSafeInteger(Number(InvId))
    )
      throw new BadRequestException('Некорректное уведомление');
    if (
      !this.robokassa.verifySignature(
        String(OutSum),
        String(InvId),
        SignatureValue,
        shp_userId,
      )
    )
      return 'bad sign';
    const payment = await this.prisma.payment.findUnique({
      where: { orderNumber: Number(InvId) },
    });
    if (!payment || payment.provider !== 'ROBOKASSA')
      throw new BadRequestException('Заказ не найден');
    if (payment.userId !== shp_userId)
      throw new BadRequestException(
        'Получатель не совпадает с владельцем заказа',
      );
    this.checkAmount(payment, OutSum, 'RUB');
    await this.settlePayment(
      payment,
      this.payerEmail(body.EMail ?? body.Email ?? body.email),
    );
    await this.prisma.payment.updateMany({
      where: { id: payment.id, externalId: null },
      data: { externalId: String(InvId) },
    });
    return `OK${InvId}`;
  }

  private async lavaRefund(body: Record<string, unknown>) {
    const data = body.data;
    if (!data || typeof data !== 'object' || Array.isArray(data))
      return { status: 'ignored' };
    const refund = data as Record<string, unknown>;
    // Partial refunds and disputes require reconciliation with the merchant.
    if (refund.refund_type !== 'full') return { status: 'ignored' };
    const invoice = refund.parent_invoice_id;
    const refundId = refund.refund_id;
    if (
      typeof body.event_id !== 'string' ||
      !isUUID(body.event_id) ||
      typeof invoice !== 'string' ||
      !isUUID(invoice) ||
      typeof refundId !== 'string' ||
      !isUUID(refundId)
    )
      throw new BadRequestException('Неверные данные возврата');
    const order = await this.prisma.payment.findUnique({
      where: { externalId: invoice },
    });
    if (!order || order.provider !== 'LAVA' || order.externalId !== invoice)
      throw new BadRequestException('Счёт не привязан к заказу');
    if (order.type !== WORKSHOP.type) return { status: 'ignored' };
    if (refund.currency !== 'USD')
      throw new BadRequestException('Неверная валюта возврата');
    this.checkAmount(order, refund.amount, refund.currency);
    await this.prisma.$transaction((tx) =>
      reverseWorkshop(tx, order, 'LAVA:' + refundId.toLowerCase()),
    );
    return { status: 'success' };
  }

  @Post('lava/webhook')
  @HttpCode(200)
  async lavaWebhook(
    @Body() body: Record<string, unknown>,
    @Headers('authorization') authHeader: string,
  ) {
    const login = this.configService.get<string>('LAVA_WEBHOOK_LOGIN');
    const password = this.configService.get<string>('LAVA_WEBHOOK_PASSWORD');
    if (!login?.trim() || !password?.trim() || typeof authHeader !== 'string')
      throw new UnauthorizedException();
    const expected = Buffer.from(
      `Basic ${Buffer.from(`${login}:${password}`).toString('base64')}`,
    );
    const received = Buffer.from(authHeader || '');
    if (
      expected.length !== received.length ||
      !crypto.timingSafeEqual(expected, received)
    )
      throw new UnauthorizedException();
    if (body?.event_type === 'refund.success' && body.eventType === undefined)
      return this.lavaRefund(body);
    // A redirect status or the first subscription charge is not a one-off
    // payment. Unknown event families are acknowledged without a mutation.
    if (
      body?.eventType !== 'payment.success' ||
      body.status !== 'completed' ||
      body.event_type !== undefined ||
      body.parentContractId != null ||
      body.subscriptionId != null ||
      body.subscriptionStatus != null ||
      body.subscription != null ||
      (body.contractType != null &&
        body.contractType !== 'ONE_TIME' &&
        body.contractType !== 'INVOICE') ||
      (body.periodicity != null && body.periodicity !== 'ONE_TIME') ||
      (body.type != null && body.type !== 'INVOICE')
    )
      return { status: 'ignored' };
    const id = body.contractId;
    if (typeof id !== 'string' || !isUUID(id))
      throw new BadRequestException('Отсутствует ID счета');
    const payment = await this.prisma.payment.findUnique({
      where: { externalId: id },
    });
    if (!payment || payment.provider !== 'LAVA' || payment.externalId !== id)
      throw new BadRequestException('Счет не привязан к заказу');
    if (body.currency !== 'USD' && body.currency !== 'EUR')
      throw new BadRequestException('Неверная валюта счёта');
    this.checkAmount(payment, body.amount, body.currency);
    const buyer = body.buyer;
    await this.settlePayment(
      payment,
      this.payerEmail(
        buyer && typeof buyer === 'object' && 'email' in buyer
          ? buyer.email
          : body.email,
      ),
    );
    return { status: 'success' };
  }
}
