import { BadRequestException } from '@nestjs/common';
import type { Payment, Prisma } from '@prisma/client';

// Settlement validates the immutable SKU even after new sales have stopped.
export const WORKSHOP = Object.freeze({
  type: 'WORKSHOP',
  targetName: 'WORKSHOP_30D',
  label: 'BeRanked Мастерская — история версий на 30 дней',
  product: 'BeRanked Workshop 30 days',
  envOfferKey: 'LAVA_OFFER_ID_WORKSHOP_30',
  days: 30,
  price: Object.freeze({ RUB: 249, USD: 5 }),
  durationMs: 30 * 24 * 60 * 60 * 1000,
  tools: Object.freeze([
    'title',
    'description',
    'cover',
    'audit',
    'competitor',
  ]),
});

export function workshopOrder(currency: 'RUB' | 'USD') {
  if (currency !== 'RUB' && currency !== 'USD') throw new BadRequestException();
  return {
    type: WORKSHOP.type,
    targetName: WORKSHOP.targetName,
    amount: WORKSHOP.price[currency],
    currency,
    provider: currency === 'RUB' ? ('ROBOKASSA' as const) : ('LAVA' as const),
  };
}

export function assertWorkshopPayment(payment: Payment) {
  if (payment.currency !== 'USD' && payment.currency !== 'RUB')
    throw new BadRequestException();
  const expected = workshopOrder(payment.currency);
  if (
    payment.type !== expected.type ||
    payment.targetName !== expected.targetName ||
    payment.provider !== expected.provider ||
    payment.amount !== expected.amount
  )
    throw new BadRequestException('Неверные условия Мастерской');
  return expected;
}

export async function grantWorkshop(
  tx: Prisma.TransactionClient,
  payment: Payment,
) {
  const expected = assertWorkshopPayment(payment);
  // Caller just atomically claimed PENDING -> SUCCESS in this transaction.
  // Serialize DIFFERENT paid orders of the same owner without changing User.plan.
  // ProductEvent has already taken a FK KEY SHARE lock. NO KEY UPDATE
  // serializes other writers without deadlocking parallel FK holders.
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${payment.userId} FOR NO KEY UPDATE`;
  const [{ start }] = await tx.$queryRaw<{ start: Date }[]>`
    SELECT GREATEST(clock_timestamp(),MAX(w."endsAt")) AS start
    FROM "WorkshopPass" w INNER JOIN "Payment" p ON w."paymentId"=p.id
    WHERE p."userId"=${payment.userId} AND w."revokedAt" IS NULL AND p.status='SUCCESS'
  `;
  const end = new Date(start.getTime() + WORKSHOP.durationMs);
  const added = await tx.$executeRaw`
    INSERT INTO "WorkshopPass" ("paymentId","startsAt","endsAt")
    SELECT id, ${start}, ${end} FROM "Payment"
    WHERE id=${payment.id} AND "userId"=${payment.userId} AND status='SUCCESS'
      AND type=${expected.type} AND "targetName"=${expected.targetName}
      AND currency=${expected.currency} AND amount=${expected.amount}
      AND provider::text=${expected.provider}
  `;
  if (added !== 1)
    throw new BadRequestException('Нет подтверждённого заказа Мастерской');
}

// A pending future pass alone does not grant access. Adjacent paid periods
// count until the first gap, even if a different period was refunded.
export async function activeUntil(
  tx: Prisma.TransactionClient,
  owner: string,
  at?: Date,
) {
  const now =
    at ??
    (await tx.$queryRaw<{ time: Date }[]>`SELECT clock_timestamp() AS time`)[0]
      .time;
  const periods = await tx.workshopPass.findMany({
    where: {
      endsAt: { gt: now },
      revokedAt: null,
      payment: {
        userId: owner,
        type: WORKSHOP.type,
        targetName: WORKSHOP.targetName,
        status: 'SUCCESS',
        workshopRefund: null,
      },
    },
    select: { startsAt: true, endsAt: true },
    orderBy: { startsAt: 'asc' },
  });
  let end: Date | null = null;
  for (const period of periods) {
    if (period.startsAt > (end ?? now)) break;
    if (!end || period.endsAt > end) end = period.endsAt;
  }
  return end;
}

// This function consumes an already authenticated, confirmed full refund.
// It cannot request a refund or charge a customer. There is no public route
// for a user to grant or reverse their own access.
export async function reverseWorkshop(
  tx: Prisma.TransactionClient,
  payment: Payment,
  reference: string,
) {
  assertWorkshopPayment(payment);
  if (
    !['PENDING', 'SUCCESS'].includes(payment.status) ||
    !reference.startsWith(payment.provider + ':') ||
    !/^[A-Z]+:[a-zA-Z0-9_-]+$/.test(reference) ||
    reference.length > 96
  )
    throw new BadRequestException('Неверные данные возврата');
  // Lock order matches the settlement path. A refund may precede the
  // payment webhook. Keep the reversal even when no pass exists yet.
  await tx.$queryRaw`SELECT id FROM "Payment" WHERE id=${payment.id} FOR NO KEY UPDATE`;
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${payment.userId} FOR NO KEY UPDATE`;
  const previous = await tx.workshopRefund.findUnique({
    where: { paymentId: payment.id },
  });
  if (previous) {
    if (previous.reference !== reference)
      throw new BadRequestException('Возврат требует сверки');
    return;
  }
  const created = await tx.workshopRefund.createMany({
    data: [{ paymentId: payment.id, reference }],
    skipDuplicates: true,
  });
  if (!created.count)
    throw new BadRequestException('Возврат уже относится к другой оплате');
  // Revoking a current or queued term must not strand later paid terms.
  // Shift only its unused part. Existing version contents remain untouched.
  const [stamp] = await tx.$queryRaw<
    { time: Date }[]
  >`SELECT clock_timestamp() AS time`;
  const period = await tx.workshopPass.findUnique({
    where: { paymentId: payment.id },
  });
  if (!period || period.revokedAt) return;
  await tx.workshopPass.update({
    where: { paymentId: payment.id },
    data: { revokedAt: stamp.time },
  });
  const unusedMs =
    period.endsAt.getTime() -
    Math.max(period.startsAt.getTime(), stamp.time.getTime());
  if (unusedMs <= 0) return;
  await tx.$executeRaw`
    UPDATE "WorkshopPass" AS w
    SET "startsAt"=w."startsAt" - ${unusedMs} * interval '1 millisecond',
        "endsAt"=w."endsAt" - ${unusedMs} * interval '1 millisecond'
    FROM "Payment" p
    WHERE w."paymentId"=p.id AND p."userId"=${payment.userId}
      AND w."startsAt">=${period.endsAt} AND w."revokedAt" IS NULL AND p.status='SUCCESS'
  `;
}
