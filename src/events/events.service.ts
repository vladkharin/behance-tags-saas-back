import { placements } from './placements';
import { entryStep, summarizeEntries, type Entry } from './entry';
import {
  summarizeTagGenerator,
  summarizeTrafficQuality,
} from './traffic-report';
import { type TrafficClass } from './traffic';
import {
  isTagGeneratorAction,
  isTagGeneratorMode,
  tagGeneratorEntity,
  TAG_GENERATOR_EVENTS,
  TAG_GENERATOR_PATH,
} from './tag-generator';
import {
  CASE_TOOL_EVENTS,
  caseToolEntity,
  isCaseToolAction,
  isCaseToolMode,
  isCaseToolPath,
  summarizeCaseTools,
} from './case-tool';
import { summarizeInteractions, validCtaPlacement } from './interactions';
import {
  isTagHelperAction,
  TAG_HELPER_EVENTS,
  TAG_HELPER_PATH,
} from './tag-helper';
import {
  cleanLanding,
  cleanVisitor,
  summarizeAcquisition,
  validSource,
} from './acquisition';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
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
  | 'SCAN_FAILED'
  | 'DEMO_PREVIEW'
  | 'CTA_CLICK'
  | 'TAG_HELPER_PREPARED'
  | 'TAG_HELPER_COPIED'
  | (typeof CASE_TOOL_EVENTS)[keyof typeof CASE_TOOL_EVENTS]
  | (typeof TAG_GENERATOR_EVENTS)[keyof typeof TAG_GENERATOR_EVENTS];

// A cohort is new accounts with a recorded registration. Background scans are
// explicitly marked and never interpreted as a visit or report view.
export function summarizeCohort(
  users: {
    id: string;
    createdAt: Date;
    productEvents: { name: string; createdAt: Date; source?: string }[];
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
    if (
      user.productEvents.some(
        (e) => e.name === 'PAYMENT_COMPLETED' && e.source !== 'robokassa-test',
      )
    )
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
    // Keep repeated renders deduplicated but allow a real later-day return to
    // be observed. UTC buckets are explicit in the admin report contract.
    const day = new Date().toISOString().slice(0, 10);
    await this.record(
      'REPORT_VIEWED',
      userId,
      project.id,
      'client',
      `report-view-v2:${userId}:${project.id}:${day}`,
    );
    return { success: true };
  }

  private exclusions() {
    return new Set(
      [
        'dom.craft.digital@gmail.com',
        ...(this.config.get<string>('ANALYTICS_EXCLUDED_EMAILS') || '').split(
          ',',
        ),
        ...(this.config.get<string>('ADMIN_EMAILS') || '').split(','),
      ]
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean),
    );
  }

  private knownInternal(email: string) {
    const normalized = email.trim().toLowerCase();
    return (
      this.exclusions().has(normalized) ||
      normalized.startsWith('dom.craft.digital+')
    );
  }

  async registered(
    user: { id: string; email: string; createdAt: Date },
    context: {
      visitorId?: string;
      entryId?: string;
      acquisitionSource?: string;
      acquisitionLandingPath?: string;
      analyticsInternal?: boolean;
    },
  ) {
    try {
      const visitorId = cleanVisitor(context.visitorId);
      await this.prisma.$transaction(
        async (tx) => {
          // Serialize claims across application processes; the follower still gets
          // a REGISTERED event, with no visitor attribution attached.
          if (visitorId)
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${visitorId}, 0))`;
          const existing = await tx.productEvent.findFirst({
            where: { name: 'REGISTERED', userId: user.id },
          });
          const explicitInternal =
            context.analyticsInternal === true ||
            this.knownInternal(user.email);
          if (existing) {
            if (explicitInternal && visitorId)
              await tx.productEvent.updateMany({
                where: { visitorId },
                data: { isInternal: true },
              });
            return;
          }
          const claimed = visitorId
            ? await tx.productEvent.findFirst({
                where: { name: 'REGISTERED', visitorId },
              })
            : null;
          const sticky = visitorId
            ? await tx.productEvent.findFirst({
                where: { visitorId, isInternal: true },
                select: { id: true },
              })
            : null;
          const page =
            visitorId && !claimed
              ? await tx.productEvent.findFirst({
                  where: {
                    name: 'PAGE_VISIT',
                    trafficClass: 'browser',
                    visitorId,
                    attributionKind: 'observed-visit',
                    landingPath: { not: null },
                    createdAt: { lte: user.createdAt },
                  },
                  orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                })
              : null;
          const observed =
            page &&
            validSource(page.source) &&
            cleanLanding(page.landingPath) &&
            user.createdAt.getTime() - page.createdAt.getTime() <=
              30 * 86400000;
          const declared =
            !claimed &&
            visitorId &&
            validSource(context.acquisitionSource) &&
            cleanLanding(context.acquisitionLandingPath);
          const isInternal = explicitInternal || !!sticky;
          const entryId = cleanVisitor(context.entryId);
          const linked =
            entryId && visitorId && !claimed && observed
              ? await tx.productEvent.findFirst({
                  where: {
                    name: 'ENTRY_STEP',
                    entityId: entryId,
                    visitorId,
                    trafficClass: 'browser',
                    attributionKind: 'PAGE_VISIT',
                    createdAt: {
                      lte: user.createdAt,
                      gte: new Date(user.createdAt.getTime() - 30 * 60_000),
                    },
                  },
                  select: { source: true },
                })
              : null;
          await tx.productEvent.createMany({
            data: [
              {
                name: 'REGISTERED',
                userId: user.id,
                entityId: user.id,
                visitorId: !claimed ? visitorId : null,
                source: observed
                  ? page.source
                  : declared
                    ? context.acquisitionSource!
                    : 'unknown',
                landingPath: observed
                  ? page.landingPath
                  : declared
                    ? cleanLanding(context.acquisitionLandingPath)
                    : null,
                attributionKind: observed
                  ? 'observed-visit'
                  : declared
                    ? 'client-declared'
                    : 'unknown',
                isInternal,
                dedupeKey: `REGISTERED:${user.id}:${user.id}`,
              },
              ...(linked
                ? [
                    {
                      name: 'ENTRY_SIGNUP',
                      userId: user.id,
                      entityId: entryId,
                      visitorId,
                      source: linked.source,
                      isInternal,
                      dedupeKey: 'entry-signup:' + user.id,
                    },
                  ]
                : []),
            ],
            skipDuplicates: true,
          });
          if (isInternal && visitorId)
            await tx.productEvent.updateMany({
              where: { visitorId },
              data: { isInternal: true },
            });
        },
        { isolationLevel: 'ReadCommitted', timeout: 10000 },
      );
    } catch {
      this.logger.error('Could not persist registration attribution');
    }
  }

  // The key separates legacy rows and traffic classes. A preview or probe
  // cannot consume a later browser observation or mark that visitor as QA.
  private async observe(
    event: {
      name: Milestone;
      visitorId: string;
      entityId: string;
      source: string;
      landingPath: string | null;
      attributionKind:
        | 'observed-visit'
        | 'client-utility'
        | 'client-click'
        | null;
      trafficClass: TrafficClass;
    },
    internal: boolean,
    entry?: Entry,
  ) {
    const { name, visitorId, entityId, trafficClass, attributionKind } = event;
    try {
      const sticky = await this.prisma.productEvent.findFirst({
        where: { visitorId, isInternal: true },
        select: { id: true },
      });
      const dedupeKey = `public-v3:${trafficClass}:${name}:${attributionKind ?? 'legacy'}:${visitorId}:${entityId}`;
      await this.prisma.productEvent.createMany({
        data: [
          { ...event, isInternal: internal === true || !!sticky, dedupeKey },
          ...entryStep(entry, event, internal === true || !!sticky),
        ],
        skipDuplicates: true,
      });
      // Insert first so a dedupe conflict cannot swallow a new QA marker.
      if (internal === true) {
        const marked = await this.prisma.productEvent.updateMany({
          where: { visitorId },
          data: { isInternal: true },
        });
        if (!marked.count) throw new Error('Internal marker was not persisted');
      }
    } catch {
      this.logger.error(`Could not persist ${name} observation`);
      if (internal === true)
        throw new ServiceUnavailableException(
          'Не удалось подтвердить исключение аналитики. Повторите позже.',
        );
    }
    return { success: true };
  }

  async visit(
    rawVisitorId: string,
    path: string,
    source: string,
    landingPath?: string,
    internal = false,
    trafficClass: TrafficClass = 'unknown',
    entry?: Entry,
  ) {
    const visitorId = cleanVisitor(rawVisitorId);
    const cleanPath = cleanLanding(path);
    if (!visitorId || !cleanPath || !validSource(source)) {
      if (internal === true)
        throw new ServiceUnavailableException(
          'Не удалось подтвердить исключение аналитики. Повторите позже.',
        );
      return { success: true };
    }
    const landing = cleanLanding(landingPath);
    return this.observe(
      {
        name: 'PAGE_VISIT',
        visitorId,
        entityId: cleanPath,
        source,
        landingPath: landing,
        attributionKind: landing ? 'observed-visit' : null,
        trafficClass,
      },
      internal,
      entry,
    );
  }

  async demoPreview(
    rawVisitorId: string,
    path: string,
    source: string,
    landingPath?: string,
    internal = false,
    trafficClass: TrafficClass = 'unknown',
    entry?: Entry,
  ) {
    const visitorId = cleanVisitor(rawVisitorId);
    if (!visitorId || path !== '/demo' || !validSource(source))
      throw new BadRequestException('Некорректное демо');
    return this.observe(
      {
        name: 'DEMO_PREVIEW',
        entityId: path,
        visitorId,
        source,
        trafficClass,
        landingPath: cleanLanding(landingPath),
        attributionKind: 'client-utility',
      },
      internal,
      entry,
    );
  }

  async cta(
    rawVisitorId: string,
    path: string,
    source: string,
    cta: string,
    landingPath?: string,
    internal = false,
    trafficClass: TrafficClass = 'unknown',
    entry?: Entry,
  ) {
    const visitorId = cleanVisitor(rawVisitorId);
    if (
      !visitorId ||
      !validSource(source) ||
      !validCtaPlacement(path, cta) ||
      (landingPath != null && !cleanLanding(landingPath))
    ) {
      throw new BadRequestException('Некорректное событие CTA');
    }
    return this.observe(
      {
        name: 'CTA_CLICK',
        visitorId,
        entityId: `${path}#${cta}`,
        source,
        landingPath: cleanLanding(landingPath),
        attributionKind: 'client-click',
        trafficClass,
      },
      internal,
      entry,
    );
  }

  async tagHelper(
    rawVisitorId: string,
    path: string,
    source: string,
    action: string,
    landingPath?: string,
    internal = false,
    trafficClass: TrafficClass = 'unknown',
    entry?: Entry,
  ) {
    const visitorId = cleanVisitor(rawVisitorId);
    if (
      !visitorId ||
      path !== TAG_HELPER_PATH ||
      !isTagHelperAction(action) ||
      !validSource(source) ||
      (landingPath != null && !cleanLanding(landingPath))
    )
      throw new BadRequestException('Некорректное событие помощника тегов');
    return this.observe(
      {
        name: TAG_HELPER_EVENTS[action],
        visitorId,
        entityId: TAG_HELPER_PATH,
        source,
        landingPath: cleanLanding(landingPath),
        attributionKind: 'client-utility',
        trafficClass,
      },
      internal,
      entry,
    );
  }

  async tagGenerator(
    rawVisitorId: string,
    path: string,
    source: string,
    action: string,
    landingPath?: string,
    internal = false,
    trafficClass: TrafficClass = 'unknown',
    mode?: unknown,
    entry?: Entry,
  ) {
    const visitorId = cleanVisitor(rawVisitorId);
    if (
      !visitorId ||
      path !== TAG_GENERATOR_PATH ||
      !isTagGeneratorAction(action) ||
      (mode !== undefined && !isTagGeneratorMode(mode)) ||
      !validSource(source) ||
      (landingPath != null && !cleanLanding(landingPath))
    )
      throw new BadRequestException('Некорректное событие подборщика тегов');
    return this.observe(
      {
        name: TAG_GENERATOR_EVENTS[action],
        visitorId,
        entityId: tagGeneratorEntity(mode),
        source,
        landingPath: cleanLanding(landingPath),
        attributionKind: 'client-utility',
        trafficClass,
      },
      internal,
      entry,
    );
  }

  async caseTool(
    rawVisitorId: string,
    path: string,
    source: string,
    action: string,
    mode: unknown,
    landingPath?: string,
    internal = false,
    trafficClass: TrafficClass = 'unknown',
    entry?: Entry,
  ) {
    const visitorId = cleanVisitor(rawVisitorId);
    if (
      !visitorId ||
      !isCaseToolPath(path) ||
      !isCaseToolAction(path, action) ||
      !isCaseToolMode(mode) ||
      !validSource(source) ||
      (landingPath != null && !cleanLanding(landingPath))
    )
      throw new BadRequestException('Некорректное событие помощника');
    return this.observe(
      {
        name: CASE_TOOL_EVENTS[action],
        visitorId,
        entityId: caseToolEntity(path, mode),
        source,
        landingPath: cleanLanding(landingPath),
        attributionKind: 'client-utility',
        trafficClass,
      },
      internal,
      entry,
    );
  }

  async funnel() {
    const now = new Date(),
      since = new Date(now.getTime() - 30 * 86400000);
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        const [users, observations, first] = await Promise.all([
          tx.user.findMany({
            select: {
              id: true,
              email: true,
              createdAt: true,
              productEvents: {
                where: {
                  name: {
                    in: [...FUNNEL_STAGES, 'PAYMENT_COMPLETED', 'ENTRY_SIGNUP'],
                  },
                  OR: [{ createdAt: { gte: since } }, { name: 'REGISTERED' }],
                },
                select: {
                  id: true,
                  name: true,
                  createdAt: true,
                  source: true,
                  entityId: true,
                  visitorId: true,
                  landingPath: true,
                  attributionKind: true,
                  isInternal: true,
                },
              },
            },
          }),
          tx.productEvent.findMany({
            where: {
              OR: [
                { name: 'PAGE_VISIT' },
                {
                  name: 'ENTRY_STEP',
                  createdAt: { gte: new Date(since.getTime() - 86400000) },
                },
                { name: 'REGISTERED' },
                { name: 'CTA_CLICK' },
                { name: TAG_HELPER_EVENTS.prepare },
                { name: TAG_HELPER_EVENTS.copy },
                { name: { in: Object.values(TAG_GENERATOR_EVENTS) } },
                {
                  name: { in: Object.values(CASE_TOOL_EVENTS) },
                  createdAt: { gte: since },
                },
                { isInternal: true },
              ],
            },
            select: {
              id: true,
              name: true,
              userId: true,
              createdAt: true,
              source: true,
              entityId: true,
              visitorId: true,
              landingPath: true,
              attributionKind: true,
              trafficClass: true,
              isInternal: true,
            },
          }),
          tx.productEvent.findFirst({
            orderBy: { createdAt: 'asc' },
            select: { createdAt: true },
          }),
        ]);
        const knownIds = new Set(
          users
            .filter((user) => this.knownInternal(user.email))
            .map((user) => user.id),
        );
        const internalVisitors = new Set<string>();
        for (const event of observations) {
          const id = cleanVisitor(event.visitorId);
          if (
            id &&
            (event.isInternal ||
              (event.name === 'REGISTERED' &&
                event.userId &&
                knownIds.has(event.userId)))
          )
            internalVisitors.add(id);
        }
        const excluded = new Set(
          users
            .filter(
              (user) =>
                knownIds.has(user.id) ||
                user.productEvents.some(
                  (event) =>
                    event.name === 'REGISTERED' &&
                    (event.isInternal ||
                      (!!event.visitorId &&
                        internalVisitors.has(event.visitorId))),
                ),
            )
            .map((user) => user.id),
        );
        const cohort = users.filter(
          (user) =>
            user.createdAt >= since &&
            user.createdAt <= now &&
            !excluded.has(user.id),
        );
        // A QA mark is sticky across events. Bot and probe classification
        // belongs only to a request and cannot disqualify another visit.
        const browserEvents = observations.filter(
          (event) => event.trafficClass === 'browser',
        );
        const eligibleUsers = users.filter((user) => !excluded.has(user.id));
        const pages = browserEvents.filter(
          (event) => event.name === 'PAGE_VISIT',
        );
        const trafficBySource = new Map<string, Set<string>>();
        for (const event of pages) {
          const id = cleanVisitor(event.visitorId);
          if (
            event.createdAt < since ||
            event.createdAt > now ||
            !id ||
            internalVisitors.has(id)
          )
            continue;
          if (!trafficBySource.has(event.source))
            trafficBySource.set(event.source, new Set());
          trafficBySource.get(event.source)!.add(id);
        }
        const acquisition = summarizeAcquisition(
          pages,
          eligibleUsers,
          internalVisitors,
          since,
          now,
          browserEvents,
        );
        return {
          since,
          placements,
          entries: summarizeEntries(
            browserEvents,
            eligibleUsers,
            internalVisitors,
            since,
            now,
          ),
          trafficQuality: summarizeTrafficQuality(
            observations,
            internalVisitors,
            since,
            now,
          ),
          caseTools: summarizeCaseTools(
            browserEvents,
            internalVisitors,
            since,
            now,
          ),
          tagGenerator: summarizeTagGenerator(
            browserEvents,
            eligibleUsers,
            internalVisitors,
            since,
            now,
          ),
          traffic: [...trafficBySource].map(([source, ids]) => ({
            source,
            sessions: ids.size,
          })),
          trackingSince: first?.createdAt || null,
          ...summarizeCohort(
            cohort.filter((user) =>
              user.productEvents.some((event) => event.name === 'REGISTERED'),
            ),
          ),
          interactions: summarizeInteractions(
            browserEvents,
            eligibleUsers,
            internalVisitors,
            since,
            now,
          ),
          acquisition: {
            ...acquisition,
            internalExcludedUsers: users.filter(
              (user) =>
                user.createdAt >= since &&
                user.createdAt <= now &&
                excluded.has(user.id),
            ).length,
            legacyVisitEventsInWindow: observations.filter(
              (event) =>
                event.name === 'PAGE_VISIT' &&
                event.createdAt >= since &&
                event.createdAt <= now &&
                event.attributionKind === null &&
                !event.isInternal &&
                (!event.visitorId || !internalVisitors.has(event.visitorId)),
            ).length,
          },
        };
      },
      { isolationLevel: 'RepeatableRead', timeout: 15000 },
    );
  }
}
