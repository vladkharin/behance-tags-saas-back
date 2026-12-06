import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { randomUUID } from 'node:crypto';

export const FUNNEL_STAGES = [
  'REGISTERED',
  'EMAIL_VERIFIED',
  'PROJECT_ADDED',
  'SCAN_COMPLETED',
  'REPORT_VIEWED',
] as const;
export type Milestone =
  | (typeof FUNNEL_STAGES)[number]
  | 'PAYMENT_COMPLETED'
  | 'MAIL_ACCEPTED'
  | 'MAIL_FAILED'
  | 'PAGE_VISIT'
  | 'SCAN_FAILED';

// A cohort is new accounts with a recorded registration. Background scans are
// explicitly marked and never interpreted as a visit or report view.
export function summarizeCohort(
  users: {
    id: string;
    createdAt: Date;
    productEvents: { name: string; createdAt: Date }[];
  }[],
) {
  const counts = FUNNEL_STAGES.map(() => 0);
  let paidUsers = 0;
  for (const user of users) {
    let previous = user.createdAt.getTime();
    for (let i = 0; i < FUNNEL_STAGES.length; i++) {
      const event = user.productEvents
        .filter(
          (e) =>
            e.name === FUNNEL_STAGES[i] && e.createdAt.getTime() >= previous,
        )
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
      if (!event) break;
      counts[i]++;
      previous = event.createdAt.getTime();
    }
    if (user.productEvents.some((e) => e.name === 'PAYMENT_COMPLETED'))
      paidUsers++;
  }
  return {
    stages: FUNNEL_STAGES.map((name, i) => ({
      name,
      users: counts[i],
      conversion: counts[0]
        ? Math.round((counts[i] / counts[0]) * 1000) / 10
        : null,
    })),
    paidUsers,
  };
}

@Injectable()
export class EventsService {
  private readonly logger = new Logger(EventsService.name);
  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
  ) {}

  // Noncritical telemetry must not break login or mail delivery. Transactional
  // project/scan/payment milestones are written in their owning transactions.
  async record(
    name: Milestone,
    userId?: string,
    entityId?: string,
    source = 'server',
    dedupeKey?: string,
    visitorId?: string,
  ) {
    try {
      await this.prisma.productEvent.createMany({
        data: [
          {
            name,
            userId,
            entityId,
            source,
            visitorId,
            dedupeKey:
              dedupeKey ||
              `${name}:${userId || 'system'}:${entityId || randomUUID()}`,
          },
        ],
        skipDuplicates: true,
      });
    } catch {
      this.logger.error('Could not persist product event');
    }
  }

  async reportViewed(userId: string, projectId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, userId },
      select: { id: true, lastAnalyzedAt: true },
    });
    if (!project?.lastAnalyzedAt)
      throw new NotFoundException('Готовый отчёт не найден');
    await this.record('REPORT_VIEWED', userId, project.id, 'client');
    return { success: true };
  }

  async visit(visitorId: string, path: string, source: string) {
    await this.record(
      'PAGE_VISIT',
      undefined,
      path,
      source,
      `visit:${visitorId}:${path}`,
      visitorId,
    );
    return { success: true };
  }

  async funnel() {
    const since = new Date(Date.now() - 30 * 86400000);
    const exclusions = [
      'dom.craft.digital@gmail.com',
      ...(this.config.get<string>('ANALYTICS_EXCLUDED_EMAILS') || '').split(
        ',',
      ),
      ...(this.config.get<string>('ADMIN_EMAILS') || '').split(','),
    ]
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    const users = await this.prisma.user.findMany({
      where: {
        createdAt: { gte: since },
        email: { notIn: exclusions },
        NOT: { email: { startsWith: 'dom.craft.digital+' } },
        productEvents: { some: { name: 'REGISTERED' } },
      },
      select: {
        id: true,
        createdAt: true,
        productEvents: {
          where: { name: { in: [...FUNNEL_STAGES, 'PAYMENT_COMPLETED'] } },
          select: { name: true, createdAt: true },
        },
      },
    });
    const first = await this.prisma.productEvent.findFirst({
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });
    const traffic = await this.prisma.$queryRaw<
      { source: string; sessions: number }[]
    >`SELECT source, COUNT(DISTINCT "visitorId")::int AS sessions FROM "ProductEvent" WHERE name = 'PAGE_VISIT' AND "createdAt" >= ${since} GROUP BY source`;
    return {
      since,
      traffic,
      trackingSince: first?.createdAt || null,
      ...summarizeCohort(users),
    };
  }
}
