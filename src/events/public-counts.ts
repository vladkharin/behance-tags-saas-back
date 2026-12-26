import { videoPlatform } from './video-source';
import { BadRequestException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { countedPages } from './countedPages';
import { ENTRY_SOURCES } from './entry';
import { validCtaPlacement } from './interactions';
import { isCaseToolAction, isCaseToolMode, isCaseToolPath } from './case-tool';
import { isTagHelperAction, TAG_HELPER_PATH } from './tag-helper';
import {
  isTagGeneratorAction,
  isTagGeneratorMode,
  TAG_GENERATOR_PATH,
} from './tag-generator';

// These anonymous steps have no counterpart in the legacy visitor funnel.
const pickerSteps = new Set([
  'started',
  'submit',
  'empty',
  'link',
  'unmatched',
  'failed',
  'result',
  'quick',
  'blank',
  'copy_request',
  'copy_failed',
]);

const sources = new Set<string>([
  ...ENTRY_SOURCES,
  'telegram',
  'vk',
  'pinterest',
  'youtube',
  'linkedin',
  'reddit',
  'bing',
  'duckduckgo',
  'instagram',
  'facebook',
  'other',
]);
const pages = new Set<string>(countedPages);

export function dayKey(now: Date) {
  return new Date(now.getTime() + 5 * 3600000).toISOString().slice(0, 10);
}

// A tagged picker action carries the source of the current view only.
function valid(path: string, source: string, metric: string) {
  if (!pages.has(path)) return false;
  const video = path === TAG_GENERATOR_PATH && videoPlatform(source);
  if (metric === 'entry') return !!video || sources.has(source);
  if (
    source !== '-' &&
    !(
      video &&
      metric.startsWith('tag-generator/') &&
      metric.split('/').length === 3
    )
  )
    return false;
  if (metric === 'navigate' || metric === 'reload') return true;
  if (metric === 'demo') return path === '/demo';
  const [tool, action, mode, ...extra] = metric.split('/');
  if (extra.length || !action) return false;
  switch (tool) {
    case 'cta':
      return mode === undefined && validCtaPlacement(path, action);
    case 'tag-helper':
      return (
        mode === undefined &&
        path === TAG_HELPER_PATH &&
        isTagHelperAction(action)
      );
    case 'tag-generator':
      return (
        path === TAG_GENERATOR_PATH &&
        ((isTagGeneratorAction(action) &&
          (mode === undefined || isTagGeneratorMode(mode))) ||
          (pickerSteps.has(action) && isTagGeneratorMode(mode)))
      );
    case 'case-tool':
      return (
        isCaseToolPath(path) &&
        isCaseToolAction(path, action) &&
        isCaseToolMode(mode)
      );
    default:
      return false;
  }
}

export function bucket(body: unknown) {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).length !== 3
  )
    throw new BadRequestException();
  const { path, source, metric } = body as Record<string, unknown>;
  if (
    typeof path !== 'string' ||
    typeof source !== 'string' ||
    typeof metric !== 'string' ||
    metric.length > 72 ||
    !valid(path, source, metric)
  )
    throw new BadRequestException();
  return { path, source, metric };
}

export async function increment(
  db: PrismaService,
  body: unknown,
  now = new Date(),
) {
  const { path, source, metric } = bucket(body);
  const day = dayKey(now);
  await db.$executeRaw`INSERT INTO "PublicDailyCount" ("day","path","source","metric","count")
    VALUES (${day}::date,${path},${source},${metric},1)
    ON CONFLICT ("day","path","source","metric") DO UPDATE SET "count" = "PublicDailyCount"."count" + 1`;
}

export async function publicReport(db: PrismaService, now = new Date()) {
  const today = dayKey(now);
  const first = new Date(today);
  first.setUTCDate(first.getUTCDate() - 29);
  const rows = await db.publicDailyCount.findMany({
    where: { day: { gte: first, lte: new Date(today) } },
    orderBy: [
      { day: 'desc' },
      { path: 'asc' },
      { source: 'asc' },
      { metric: 'asc' },
    ],
  });
  // A second projection of the same counters, never additional views.
  // Legacy consumers require '-' on actions and one row per daily bucket.
  const totals = new Map<string, (typeof rows)[number]>();
  const videoRows: typeof rows = [];
  for (const r of rows) {
    const site = videoPlatform(r.source);
    if (site) videoRows.push(r);
    const source = site ? (r.metric === 'entry' ? site : '-') : r.source;
    const key = [r.day.toISOString(), r.path, source, r.metric].join('|');
    const prior = totals.get(key);
    if (prior) prior.count += r.count;
    else totals.set(key, { ...r, source });
  }
  const format = (r: (typeof rows)[number]) => ({
    ...r,
    day: r.day.toISOString().slice(0, 10),
  });
  return {
    today,
    rows: Array.from(totals.values(), format),
    videoRows: videoRows.map(format),
  };
}
