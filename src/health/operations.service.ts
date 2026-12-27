import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';

export async function bounded<T>(
  promise: Promise<T>,
  timeoutMs = 4000,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Probe timeout')), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer!);
  }
}
@Injectable()
export class OperationsService {
  constructor(
    private prisma: PrismaService,
    @InjectQueue('scraper-queue') private queue: Queue,
  ) {}
  async readiness() {
    const [database, scanner] = await Promise.all([
      bounded(Promise.resolve(this.prisma.$queryRaw`SELECT 1`)).then(
        () => 'up',
        () => 'down',
      ),
      bounded(
        Promise.all([
          this.queue.getJobCounts('waiting', 'active'),
          this.queue.getWorkers(),
          this.queue.isPaused(),
        ]),
      ).then(
        ([, workers, paused]) =>
          workers.length > 0 && !paused ? 'up' : 'down',
        () => 'down',
      ),
    ]);
    return {
      status: database === 'up' && scanner === 'up' ? 'ok' : 'error',
      timestamp: new Date().toISOString(),
      services: { database, scanner },
    };
  }
  async details() {
    const since = new Date(Date.now() - 24 * 3600000);
    const stale = new Date(Date.now() - 20 * 60000);
    const [
      readiness,
      mailAccepted,
      mailFailed,
      failedProjects,
      stuckProjects,
      lastMail,
      scanFailures,
      limiterTtl,
    ] = await Promise.all([
      this.readiness(),
      this.prisma.productEvent.count({
        where: { name: 'MAIL_ACCEPTED', createdAt: { gte: since } },
      }),
      this.prisma.productEvent.count({
        where: { name: 'MAIL_FAILED', createdAt: { gte: since } },
      }),
      this.prisma.project.count({
        where: {
          analysisStatus: 'FAILED',
          lastAnalysisAttemptAt: { gte: since },
        },
      }),
      this.prisma.project.count({
        where: {
          analysisStatus: { in: ['PENDING', 'PROCESSING'] },
          lastAnalysisAttemptAt: { lt: stale },
        },
      }),
      this.prisma.productEvent.findFirst({
        where: { name: { in: ['MAIL_ACCEPTED', 'MAIL_FAILED'] } },
        orderBy: { createdAt: 'desc' },
        select: { name: true, source: true, createdAt: true },
      }),
      this.prisma.productEvent.count({
        where: { name: 'SCAN_FAILED', createdAt: { gte: since } },
      }),
      bounded(this.queue.getRateLimitTtl(1)),
    ]);
    return {
      ...readiness,
      since,
      mail: {
        accepted24h: mailAccepted,
        failed24h: mailFailed,
        lastAttempt: lastMail,
        note: 'Принято провайдером; получение во входящих проверяется отдельно',
      },
      scanner: {
        nextStartDelayMs: Math.max(0, limiterTtl),
        technicalFailures24h: scanFailures,
        failedProjects24h: failedProjects,
        stuckProjects,
        staleAfterMinutes: 20,
      },
    };
  }
}
