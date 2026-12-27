import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { AnalysisStatus, Plan, Prisma } from '@prisma/client';
import type { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../prisma/prisma.service';
import { normalizeTags } from './tag-normalization';

type Pending = {
  state: 'pending';
  url: string;
  behanceId: string;
  custom: string[];
  isCompetitor: boolean;
};
type Preview = {
  state: 'ready';
  canSelect: boolean;
  title: string;
  phrases: string[];
  cost: number;
  balance: number;
  scheduled: boolean;
  expiresAt: number;
  native: string[];
  tracked: string[];
  projectId: string | null;
  revision: string | null;
};
type Quote = Omit<Pending, 'state'> & Preview;
type Stored =
  | Pending
  | Quote
  | { state: 'failed'; message: string }
  | { state: 'accountConflict' };
export type ConfirmedImport = {
  owner: string;
  skippedNative?: string[];
  native: string[];
  tracked: string[];
  phrases: string[];
  custom: string[];
  cost: number;
};
export const sameTags = (a: string[], b: string[]) =>
  JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const key = (owner: string, id: string) => 'import-quote:' + owner + ':' + id;
function expired(): never {
  throw new ConflictException(
    'Расчёт устарел или уже использован. Обновите список проектов и пересчитайте стоимость.',
  );
}
type Db = Pick<Prisma.TransactionClient, 'project' | 'user'>;
async function context(db: Db, owner: string, input: Omit<Pending, 'state'>) {
  const user = await db.user.findUnique({
    where: { id: owner },
    select: { plan: true, tagBalance: true, planExpiresAt: true },
  });
  if (!user) throw new NotFoundException('Пользователь не найден');
  const plan =
    user.planExpiresAt && user.planExpiresAt.getTime() <= Date.now()
      ? Plan.FREE
      : user.plan;
  if (input.custom.length && plan === Plan.FREE)
    throw new BadRequestException('Свои фразы доступны на платных тарифах.');
  const project = await db.project.findUnique({
    where: { userId_behanceId: { userId: owner, behanceId: input.behanceId } },
    include: { tags: { include: { tag: true } } },
  });
  if (project && project.userId !== owner) expired();
  if (
    project?.analysisStatus === AnalysisStatus.PENDING ||
    project?.analysisStatus === AnalysisStatus.PROCESSING
  )
    throw new ConflictException(
      'Проект уже проверяется. Дождитесь окончания проверки.',
    );
  if (!project) {
    const limit =
      plan === Plan.PRO_STREAM ? 10 : plan === Plan.DAILY_FRESH ? 3 : 1;
    if ((await db.project.count({ where: { userId: owner } })) >= limit)
      throw new BadRequestException(
        'Лимит проектов исчерпан. Выберите другой тариф.',
      );
  }
  const tracked = normalizeTags(
    project?.tags.filter((t) => t.isActive).map((t) => t.tag.name) ?? [],
  );
  const excluded = normalizeTags(
    project?.tags.filter((t) => !t.isActive).map((t) => t.tag.name) ?? [],
  );
  return {
    canSelect: !project || (!project.lastAnalyzedAt && !project.tags.length),
    balance: user.tagBalance,
    scheduled: project?.isScheduled ?? !input.isCompetitor,
    isCompetitor: project?.isCompetitor ?? input.isCompetitor === true,
    projectId: project?.id ?? null,
    revision: project?.updatedAt.toISOString() ?? null,
    tracked,
    excluded,
  };
}
function combine(
  ctx: Awaited<ReturnType<typeof context>>,
  native: string[],
  custom: string[],
) {
  return normalizeTags(
    ctx.tracked,
    native.filter((t) => !ctx.excluded.includes(t)),
    custom,
  );
}
export class ImportQuotes {
  constructor(
    private readonly db: PrismaService,
    private readonly queue: Queue,
  ) {}
  async start(
    owner: string,
    url: string,
    tags: string[] = [],
    isCompetitor = false,
  ) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new BadRequestException('Проверьте ссылку Behance.');
    }
    const behanceId = parsed.pathname.match(/^\/gallery\/(\d+)(?:\/|$)/)?.[1];
    if (
      !behanceId ||
      !['http:', 'https:'].includes(parsed.protocol) ||
      !['www.behance.net', 'behance.net'].includes(parsed.hostname) ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      url.length > 2048
    )
      throw new BadRequestException('Нужна ссылка на проект Behance.');
    const input: Pending = {
      state: 'pending',
      isCompetitor: isCompetitor === true,
      url: 'https://www.behance.net' + parsed.pathname,
      behanceId,
      custom: normalizeTags(tags ?? []),
    };
    await context(this.db, owner, input);
    const remaining = await this.queue.getRateLimitTtl(1);
    if (remaining > 30_000) {
      throw new ConflictException(
        `Сканер на паузе. Повторите через ${Math.ceil(remaining / 1000)} с. Проверки не списаны.`,
      );
    }
    const id = randomUUID();
    const redis = await this.queue.getBackend().client;
    await redis.set(key(owner, id), JSON.stringify(input), { EX: 180 });
    await redis.set(key(owner, id) + ':worker', '1', { EX: 180 });
    await this.queue.add(
      'preview-import',
      { owner, id },
      { jobId: 'preview-' + id, removeOnComplete: true, removeOnFail: true },
    );
    return { id };
  }
  private async read(owner: string, id: string) {
    const raw = await (
      await this.queue.getBackend().client
    ).get(key(owner, id));
    if (!raw) expired();
    const data = JSON.parse(raw) as Stored;
    if (data.state === 'ready' && data.expiresAt <= Date.now()) expired();
    return data;
  }
  async prepare(
    owner: string,
    id: string,
    load: (
      url: string,
      behanceId: string,
    ) => Promise<{ name: string; tags: { title: string }[] }>,
  ) {
    const input = await this.read(owner, id);
    if (input.state !== 'pending') return;
    const redis = await this.queue.getBackend().client;
    if ((await redis.del(key(owner, id) + ':worker')) !== 1) return;
    let result: Stored;
    try {
      const metadata = await load(input.url, input.behanceId);
      const native = normalizeTags(metadata.tags.map((t) => t.title));
      const ctx = await context(this.db, owner, input);
      const phrases = combine(ctx, native, input.custom);
      result = {
        ...input,
        state: 'ready',
        canSelect: ctx.canSelect,
        title: metadata.name,
        native,
        phrases,
        cost: phrases.length,
        balance: ctx.balance,
        scheduled: ctx.scheduled,
        isCompetitor: ctx.isCompetitor,
        projectId: ctx.projectId,
        revision: ctx.revision,
        tracked: ctx.tracked,
        expiresAt: Date.now() + 600000,
      };
    } catch {
      result = {
        state: 'failed',
        message:
          'Не удалось получить состав проекта. Проверьте ссылку и повторите расчёт позже.',
      };
    }
    // An abandoned or duplicate worker must not extend an already spent quote.
    if ((await this.read(owner, id)).state === 'pending')
      await redis.set(key(owner, id), JSON.stringify(result), { EX: 600 });
  }
  async status(owner: string, id: string) {
    const data = await this.read(owner, id);
    if (data.state === 'pending') return { state: data.state };
    // Old workers may have left a pre-migration conflict for up to ten minutes.
    if (data.state === 'accountConflict') expired();
    if (data.state === 'failed') return data;
    const { title, behanceId, url, phrases, cost, balance, expiresAt } = data;
    return {
      state: 'ready',
      id,
      owner,
      scheduled: data.scheduled,
      isCompetitor: data.isCompetitor === true,
      existing: data.projectId !== null,
      canSelect: data.canSelect === true,
      title,
      behanceId,
      url,
      phrases,
      cost,
      balance,
      expiresAt,
    };
  }
  async confirm(
    owner: string,
    id: string,
    amount: number,
    selected?: string[],
    oneTime = false,
  ) {
    const quote = await this.read(owner, id);
    if (quote.state !== 'ready' || quote.cost !== quote.phrases.length)
      expired();
    // A one-off import must never toggle an existing project's schedule.
    if (oneTime && (quote.projectId !== null || !quote.scheduled)) expired();
    // Only the canonical phrases of this account's unspent quote may be billed.
    if (
      selected !== undefined &&
      (!quote.canSelect || !Array.isArray(selected))
    )
      expired();
    const requested = new Set(selected ?? quote.phrases);
    const phrases = quote.phrases.filter((t) => requested.has(t));
    const cost = phrases.length;
    if (
      !cost ||
      cost !== amount ||
      cost !== requested.size ||
      (selected !== undefined && cost !== selected.length)
    )
      expired();
    const skippedNative = quote.canSelect
      ? quote.native.filter((t) => !requested.has(t))
      : [];
    const redis = await this.queue.getBackend().client;
    if ((await redis.del(key(owner, id))) !== 1) expired();
    const project = await this.db
      .$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${owner} FOR UPDATE`;
        const ctx = await context(tx, owner, quote);
        if (
          quote.expiresAt <= Date.now() ||
          (selected !== undefined && !ctx.canSelect) ||
          ctx.projectId !== quote.projectId ||
          ctx.isCompetitor !== (quote.isCompetitor === true) ||
          ctx.scheduled !== quote.scheduled ||
          ctx.revision !== quote.revision ||
          !sameTags(ctx.tracked, quote.tracked) ||
          !sameTags(combine(ctx, quote.native, quote.custom), quote.phrases)
        )
          expired();
        if (ctx.balance < cost)
          throw new BadRequestException(
            'Недостаточно проверок. Сократите список или пополните баланс.',
          );
        const data = {
          url: quote.url,
          title: quote.title,
          analysisStatus: AnalysisStatus.PENDING,
          analysisError: null,
          lastAnalysisAttemptAt: new Date(),
        };
        if (ctx.projectId && ctx.revision) {
          const claimed = await tx.project.updateMany({
            where: {
              id: ctx.projectId,
              userId: owner,
              updatedAt: new Date(ctx.revision),
              analysisStatus: {
                in: [AnalysisStatus.IDLE, AnalysisStatus.FAILED],
              },
            },
            data,
          });
          if (claimed.count !== 1) expired();
          return tx.project.findUniqueOrThrow({ where: { id: ctx.projectId } });
        }
        const created = await tx.project.create({
          data: {
            ...data,
            behanceId: quote.behanceId,
            userId: owner,
            isCompetitor: ctx.isCompetitor,
            isScheduled: ctx.scheduled && !oneTime,
          },
        });
        await tx.productEvent.createMany({
          data: [
            {
              name: 'PROJECT_ADDED',
              userId: owner,
              entityId: created.id,
              dedupeKey: 'project:' + created.id,
            },
          ],
          skipDuplicates: true,
        });
        return created;
      })
      .catch((e: unknown) => {
        if (
          e instanceof Prisma.PrismaClientKnownRequestError &&
          e.code === 'P2002'
        ) {
          expired();
        }
        throw e;
      });
    const confirmed: ConfirmedImport = {
      owner,
      cost,
      ...(skippedNative.length ? { skippedNative } : {}),
      tracked: quote.tracked,
      phrases,
      native: quote.native,
      custom: quote.custom.filter((t) => requested.has(t)),
    };
    try {
      await this.queue.add(
        'confirmed-import',
        { projectId: project.id, confirmed },
        {
          jobId: 'confirmed-' + id,
          timestamp: project.lastAnalysisAttemptAt!.getTime(),
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    } catch {
      await this.db.project.updateMany({
        where: {
          id: project.id,
          userId: owner,
          analysisStatus: AnalysisStatus.PENDING,
          lastAnalysisAttemptAt: project.lastAnalysisAttemptAt,
        },
        data: {
          analysisStatus: AnalysisStatus.FAILED,
          analysisError:
            'Очередь недоступна. Обновите проект и повторите расчёт.',
        },
      });
      throw new ConflictException(
        'Очередь недоступна. Обновите список проектов.',
      );
    }
    return project;
  }
}
