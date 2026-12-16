import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Headers,
  HttpCode,
  Logger,
  Post,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Payment, Plan } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { isEmail } from 'class-validator';
import * as crypto from 'crypto';
import { RobokassaService } from './robokassa.service';
import { PLANS_CONFIG, FUEL_CONFIG } from './billing.constants';
import { PrismaService } from '../prisma/prisma.service';
import { LavaService } from './lava.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/user.decorator';
import { CreatePaymentDto } from './dto/billing.dto';

@Controller('billing')
export class BillingController {
  private readonly logger = new Logger(BillingController.name);
  constructor(
    private prisma: PrismaService,
    private robokassa: RobokassaService,
    private lavatop: LavaService,
    private configService: ConfigService,
  ) {}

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
    const catalog = type === 'PLAN' ? PLANS_CONFIG : FUEL_CONFIG;
    const config = Object.prototype.hasOwnProperty.call(catalog, target)
      ? catalog[target]
      : undefined;
    if (!config) throw new BadRequestException('Неверный тариф или пакет');
    // The configured plan offers are subscriptions. The site sells 30-day
    // passes. Do not send ONE_TIME or override the price of a subscription.
    // Keep existing linked invoice callbacks independent of new checkout.
    if (currency === 'USD' && type === 'PLAN') {
      throw new BadRequestException(
        'Оплата тарифов в USD временно недоступна. Выберите RUB и подтвердите сумму заново.',
      );
    }
    if (currency !== 'RUB' && currency !== 'USD') {
      throw new BadRequestException('Нет цены для выбранной валюты');
    }
    const offerId =
      currency === 'RUB'
        ? undefined
        : this.configService.get<string>(config.envOfferKey);
    if (currency !== 'RUB' && !offerId)
      throw new BadRequestException('Ошибка конфигурации платежного шлюза');
    const payment = await this.prisma.payment.create({
      data: {
        userId: user.id,
        amount: currency === 'RUB' ? config.priceRub : config.priceUsd,
        currency,
        provider: currency === 'RUB' ? 'ROBOKASSA' : 'LAVA',
        type,
        targetName: target,
        status: 'PENDING',
      },
    });
    if (currency === 'RUB') {
      try {
        return {
          url: this.robokassa.generatePaymentUrl(
            user.id,
            payment.amount,
            payment.orderNumber,
            config.label,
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
        offerId!,
        payment.amount,
        currency,
      );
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
    const config =
      payment.type === 'PLAN'
        ? PLANS_CONFIG[payment.targetName]
        : FUEL_CONFIG[payment.targetName];
    if (!config) throw new BadRequestException('Неизвестный продукт заказа');
    await this.prisma.$transaction(async (tx) => {
      // Only the winner of the conditional row update credits the immutable order owner.
      const claimed = await tx.payment.updateMany({
        where: { id: payment.id, status: { not: 'SUCCESS' } },
        data: { status: 'SUCCESS', payerEmail },
      });
      if (claimed.count === 0) {
        if (payerEmail)
          await tx.payment.updateMany({
            where: { id: payment.id, payerEmail: null },
            data: { payerEmail },
          });
        return;
      }
      await tx.productEvent.createMany({
        data: [
          {
            name: 'PAYMENT_COMPLETED',
            source: payment.provider === 'ROBOKASSA'
              ? this.configService.get<string>('ROBO_IS_TEST') === '1' ? 'robokassa-test' : 'robokassa-live'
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
  async robokassaResult(@Body() body: any) {
    const { OutSum, InvId, SignatureValue, shp_userId } = body;
    if (
      typeof SignatureValue !== 'string' ||
      typeof shp_userId !== 'string' ||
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
    this.logger.log(`[Robokassa] Заказ #${InvId} обработан`);
    return `OK${InvId}`;
  }

  @Post('lava/webhook')
  @HttpCode(200)
  async lavaWebhook(
    @Body() body: any,
    @Headers('authorization') authHeader: string,
  ) {
    const login = this.configService.get<string>('LAVA_WEBHOOK_LOGIN');
    const password = this.configService.get<string>('LAVA_WEBHOOK_PASSWORD');
    if (!login || !password) throw new UnauthorizedException();
    const expected = Buffer.from(
      `Basic ${Buffer.from(`${login}:${password}`).toString('base64')}`,
    );
    const received = Buffer.from(authHeader || '');
    if (
      expected.length !== received.length ||
      !crypto.timingSafeEqual(expected, received)
    )
      throw new UnauthorizedException();
    if (
      body.eventType
        ? body.eventType !== 'payment.success'
        : body.status !== 'success'
    )
      return { status: 'ignored' };
    const id = body.contractId ?? body.invoiceId ?? body.id;
    if (typeof id !== 'string' || !id)
      throw new BadRequestException('Отсутствует ID счета');
    const payment = await this.prisma.payment.findUnique({
      where: { externalId: id },
    });
    if (!payment || payment.provider !== 'LAVA')
      throw new BadRequestException('Счет не привязан к заказу');
    this.checkAmount(payment, body.amount, body.currency);
    await this.settlePayment(
      payment,
      this.payerEmail(body.buyer?.email ?? body.email),
    );
    return { status: 'success' };
  }
}
