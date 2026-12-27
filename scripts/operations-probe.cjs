// Read-only internal probe. Execute with the existing application environment.
const { PrismaClient } = require('@prisma/client');
const { Queue } = require('bullmq');
const { OperationsService, bounded } = require('../dist/src/health/operations.service');
const prisma = new PrismaClient();
const queue = new Queue('scraper-queue', {connection: {
  host: process.env.REDIS_HOST || '127.0.0.1', port: Number(process.env.REDIS_PORT) || 6379,
  password: process.env.REDIS_PASSWORD || undefined, connectTimeout: 4000, maxRetriesPerRequest: 1,
}});
queue.on('error', () => {});
(async () => {
  const operations = await bounded(new OperationsService(prisma, queue).details(), 8000);
  const recentFailures = await bounded(prisma.productEvent.findMany({where: {name: {in: ['MAIL_FAILED', 'SCAN_FAILED']}, createdAt: {gte: new Date(Date.now() - 24 * 3600000)}}, orderBy: {createdAt: 'desc'}, take: 20, select: {id: true, name: true, createdAt: true}}), 4000);
  const failed = operations.status !== 'ok' || operations.scanner.nextStartDelayMs >= 1200000 || operations.scanner.stuckProjects > 0 || recentFailures.length > 0;
  console.log(JSON.stringify({passed: !failed, ...operations, recentFailures}));
  if (failed) process.exitCode = 1;
})().catch(() => { console.log(JSON.stringify({passed: false, error: 'Operational probe failed or timed out'})); process.exitCode = 2; })
.finally(async () => { await Promise.allSettled([queue.close(), prisma.$disconnect()]); });
setTimeout(() => process.exit(process.exitCode || 2), 15000).unref();
