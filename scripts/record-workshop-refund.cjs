'use strict';
// Local bookkeeping only, after independently verifying a full Robokassa refund.
// No network calls to providers. Never accept these fields via a public route.
const { readFileSync } = require('node:fs');
const { PrismaClient } = require('@prisma/client');
const { assertWorkshopPayment, reverseWorkshop } = require('../dist/src/billings/workshop');

async function record(prisma, input, apply = false) {
  const { orderNumber, paymentId, amount, currency, refundId } = input;
  if (!Number.isSafeInteger(orderNumber) || orderNumber <= 0 ||
      typeof paymentId !== 'string' || typeof refundId !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,80}$/.test(refundId)) throw new Error('Invalid identifiers');
  const reference = 'ROBOKASSA:' + refundId;
  return prisma.$transaction(async tx => {
    const payment = await tx.payment.findUnique({ where: { orderNumber } });
    if (!payment || payment.id !== paymentId || payment.provider !== 'ROBOKASSA' ||
        payment.status !== 'SUCCESS' || payment.externalId !== String(orderNumber) ||
        amount !== payment.amount || currency !== payment.currency) throw new Error('Order mismatch');
    assertWorkshopPayment(payment);
    const prior = await tx.workshopRefund.findFirst({ where: { OR: [{paymentId}, {reference}] } });
    if (prior) {
      if (prior.paymentId !== paymentId || prior.reference !== reference) throw new Error('Refund mismatch');
      return 'Already recorded';
    }
    if (!apply) return 'Dry run matched a settled Workshop order. No changes.';
    await reverseWorkshop(tx, payment, reference);
    return 'Full refund recorded locally';
  });
}

if (require.main === module) {
  const prisma = new PrismaClient();
  (async () => {
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 1 || args[0] !== '--record-confirmed-full-refund'))
      throw new Error('Unexpected option');
    console.log(await record(prisma, JSON.parse(readFileSync(0, 'utf8')), args.length === 1));
  })().catch(() => {
    console.error('Unable to verify or record the refund. Reconcile manually.');
    process.exitCode = 1;
  }).finally(() => prisma.$disconnect());
}
module.exports = { record };
