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

  private availableUsdFuel() {
    // Compare every configured ID before filtering on price or readiness.
    // Two aliases must disable both offers, even if only one would be ready.
    const normalized = (id: unknown) =>
      typeof id === 'string' ? id.trim().toLowerCase() : '';
    const legacy = new Set(
      [...Object.values(PLANS_CONFIG), ...Object.values(FUEL_CONFIG)].map(
        ({ envOfferKey }) => normalized(this.configService.get(envOfferKey)),
      ),
    );
    const offers = USD_FUEL_CONFIG.map((sku) => ({
      ...sku,
      offerId: this.configService.get<string>(sku.envOfferKey) ?? '',
    }));
    return offers.filter(({ offerId, priceUsd }) => {
      const key = normalized(offerId);
      return (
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
    return { usdFuel: this.availableUsdFuel().map(({ target }) => target) };
  }

  private checkout({ type, target, currency }: CreatePaymentDto) {
    if (currency === 'USD') {
      if (type === 'PLAN') {
        throw new BadRequestException(
          'Оплата тарифов в USD временно недоступна. Выберите RUB и подтвердите сумму заново.',
        );
      }
      const pack =
        type === 'FUEL' &&
        this.availableUsdFuel().find((item) => item.target === target);
      if (!pack)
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
    if (!config) throw new BadRequestException('Неизвестный продукт заказа');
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
      await tx.user.update({
        where: { id: payment.userId },
        data: {
          tagBalance: { increment: config.tags },
          ...(payment.type === 'PLAN'
            ? {
                plan: payment.targetName as Plan,
                planExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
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
