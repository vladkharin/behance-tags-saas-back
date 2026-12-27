import { pauseMs, retryAfterMs, scannerPause } from './behance-pause';
import type { BehanceStage } from './behance-response';
import { ImportQuotes, sameTags, type ConfirmedImport } from './import-quotes';
import { failureSource, retryDelayMs, validateSubset, type PartialScan } from './scan-policy';
import { Optional } from '@nestjs/common';
import { EventsService } from '../events/events.service';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue, type JobType } from 'bullmq';
import puppeteer from 'puppeteer-extra';
import type { Page } from 'puppeteer';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import { randomUUID } from 'node:crypto';
import { AnalysisStatus, Plan, Prisma } from '@prisma/client';
import { Cron, CronExpression } from '@nestjs/schedule';
import { subHours } from 'date-fns';
import { normalizeTags } from './tag-normalization';
import {
  BehanceProviderError,
  httpFailure,
  providerUserError,
  requestBehanceGraphql,
  searchProjectIds as parseSearchProjectIds,
} from './behance-response';
import { extractPublicGalleryDom, publicGalleryMetadata } from './public-gallery';
import { observeNavigationFailure } from './navigation-diagnostics';
import {
  normalizeImportOptions,
  normalizeNativeSelection,
  normalizeNativeSelectionTags,
  replaceNativeSelection,
  type ImportOptions,
  type NativeSelection,
} from './native-selection';

puppeteer.use(StealthPlugin());

const PLAN_UPDATE_INTERVALS = {
  FREE: 168, // 7 дней
  DAILY_FRESH: 72, // 3 дня
  PRO_STREAM: 24, // 24 часа
};

const DEMO_PROJECT_ID = 'demo-showcase-project';

const DEMO_SHOWCASE_PROJECT = {
  id: DEMO_PROJECT_ID,
  behanceId: '218492041',
  title: 'LOOP - Motion Design & 3D Brand Showcase 2026',
  url: 'https://www.behance.net/gallery/218492041/LOOP-Motion-Design-Festival',
  views: 48920,
  appreciations: 4150,
  comments: 312,
  userId: 'demo-user',
  lastAnalyzedAt: new Date().toISOString(),
  isScheduled: true,
  analysisStatus: 'IDLE',
  createdAt: '2026-08-01T10:00:00.000Z',
  updatedAt: new Date().toISOString(),
};

const DEMO_SHOWCASE_TAGS_MATRIX = [
  { tag: 'motion design', currentRank: 1, bestRank: 1, previousRank: 2, rankDelta: 1, onChart: true },
  { tag: '3d animation', currentRank: 2, bestRank: 2, previousRank: 3, rankDelta: 1, onChart: true },
  { tag: 'ui/ux', currentRank: 3, bestRank: 3, previousRank: 3, rankDelta: 0, onChart: true },
  { tag: 'branding', currentRank: 4, bestRank: 4, previousRank: 5, rankDelta: 1, onChart: true },
  { tag: 'graphic design', currentRank: 5, bestRank: 5, previousRank: 6, rankDelta: 1, onChart: true },
  { tag: 'logotype', currentRank: 7, bestRank: 7, previousRank: 9, rankDelta: 2, onChart: true },
  { tag: 'cyberpunk', currentRank: 8, bestRank: 8, previousRank: 10, rankDelta: 2, onChart: true },
  { tag: 'art direction', currentRank: 10, bestRank: 10, previousRank: 12, rankDelta: 2, onChart: true },
  { tag: '3d render', currentRank: 12, bestRank: 11, previousRank: 15, rankDelta: 3, onChart: false },
  { tag: 'visual identity', currentRank: 14, bestRank: 12, previousRank: 18, rankDelta: 4, onChart: false },
  { tag: 'web design', currentRank: 16, bestRank: 15, previousRank: 20, rankDelta: 4, onChart: false },
  { tag: 'typography', currentRank: 21, bestRank: 19, previousRank: 25, rankDelta: 4, onChart: false },
  { tag: 'poster design', currentRank: 25, bestRank: 22, previousRank: 30, rankDelta: 5, onChart: false },
  { tag: 'cgi', currentRank: 28, bestRank: 24, previousRank: 32, rankDelta: 4, onChart: false },
  { tag: 'figma', currentRank: 34, bestRank: 30, previousRank: 38, rankDelta: 4, onChart: false },
  { tag: 'cinema 4d', currentRank: 42, bestRank: 38, previousRank: 45, rankDelta: 3, onChart: false },
  { tag: 'octane render', currentRank: 48, bestRank: 42, previousRank: 52, rankDelta: 4, onChart: false },
  { tag: 'blender 3d', currentRank: 55, bestRank: 50, previousRank: 60, rankDelta: 5, onChart: false },
  { tag: 'digital art', currentRank: 63, bestRank: 58, previousRank: 68, rankDelta: 5, onChart: false },
  { tag: 'after effects', currentRank: 71, bestRank: 65, previousRank: 75, rankDelta: 4, onChart: false },
];

const DEMO_SHOWCASE_SUGGESTED_TAGS = [
  'motion design 3d', '3d animation showcase', 'cyberpunk ui', 'logotype 3d', 'branding festival',
  'visual identity 2026', 'cgi motion graphics', 'abstract 3d render', 'creative art direction',
  '3d typography', 'octane 3d animation', 'ui/ux motion', 'behance top 3d', 'futuristic branding',
  'dizajn logotipa 3d', 'firmennyj stil motion', 'brending festivalya', '3d logo design',
  'blender motion graphics', 'cinema 4d art', '3d brandbook', 'brand identity 3d'
];

function getDemoShowcaseHistory() {
  const history: Record<string, Array<{ date: string; rank: number }>> = {};
  const tagsTrendData: Record<string, number[]> = {
    'motion design': [12, 11, 9, 8, 7, 6, 5, 5, 4, 3, 3, 2, 2, 1],
    '3d animation': [18, 16, 15, 12, 10, 9, 7, 6, 5, 4, 3, 3, 2, 2],
    'ui/ux': [10, 9, 8, 7, 6, 5, 5, 4, 4, 3, 3, 3, 3, 3],
    'branding': [14, 13, 11, 10, 8, 7, 6, 5, 5, 4, 4, 5, 4, 4],
    'graphic design': [16, 14, 12, 11, 9, 8, 7, 6, 5, 5, 5, 6, 5, 5],
    'logotype': [20, 18, 16, 14, 12, 11, 9, 8, 8, 7, 7, 9, 7, 7],
    'cyberpunk': [22, 20, 18, 15, 13, 11, 10, 9, 8, 8, 8, 10, 8, 8],
    'art direction': [25, 22, 19, 17, 14, 12, 11, 10, 10, 10, 10, 12, 10, 10],
  };

  const today = new Date();
  for (const [tag, ranks] of Object.entries(tagsTrendData)) {
    history[tag] = ranks.map((rank, i) => {
      const d = new Date(today);
      d.setDate(d.getDate() - (13 - i));
      return {
        date: d.toISOString().split('T')[0],
        rank,
      };
    });
  }
  return history;
}

// Tag is a shared dictionary. Only the project relation and its history belong
// to the observer. Empty-update Prisma upserts can race on first use of a name.
async function resolveTagIds(tx: Prisma.TransactionClient, names: string[]) {
  const keys = [...new Set(names)].sort();
  if (!keys.length) return new Map<string, string>();
  await tx.tag.createMany({
    data: keys.map((name) => ({ name })),
    skipDuplicates: true,
  });
  const rows = await tx.tag.findMany({
    where: { name: { in: keys } },
    select: { name: true, id: true },
  });
  if (rows.length !== keys.length) throw new Error('Tag dictionary incomplete');
  return new Map(rows.map((row) => [row.name, row.id]));
}

@Injectable()
export class ScraperService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ScraperService.name);
  private readonly MAX_RETRIES = 3;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    @InjectQueue('scraper-queue') private readonly scraperQueue: Queue,
    @Optional() private readonly events?: EventsService,
  ) {}

  get quotes() { return new ImportQuotes(this.prisma, this.scraperQueue); }

  async prepareImport(owner: string, id: string) {
    return this.quotes.prepare(owner, id, async (url, behanceId) => {
      const instance = await this.initBrowser();
      try {
        return await this.fetchProjectStats(instance.page, behanceId, undefined, url);
      } finally {
        await this.closeBrowser(instance.browser);
      }
    });
  }

  async onApplicationBootstrap() {
    await this.expirePlans();
    // Keep jobs which BullMQ can still resume after a restart. Only release
    // database states with no live queue job, so clients can retry them.
    // BullMQ 6 omits the paused list from JobType and from waiting.
    // The Redis backend still reads it as a separate list.
    const jobs = await this.scraperQueue.getJobs([
      'active', 'waiting', 'delayed', 'prioritized', 'paused' as JobType,
    ]);
    const liveProjectIds = jobs.map(job => job.data.projectId).filter(Boolean);
    await this.prisma.project.updateMany({
      where: {
        analysisStatus: { in: [AnalysisStatus.PENDING, AnalysisStatus.PROCESSING] },
        ...(liveProjectIds.length ? { id: { notIn: liveProjectIds } } : {}),
      },
      data: { analysisStatus: AnalysisStatus.FAILED, analysisError: 'Задача прервана перезапуском. Повторите импорт или анализ.' },
    });
  }

  private async expirePlans() {
    await this.prisma.user.updateMany({
      where: { plan: { not: Plan.FREE }, planExpiresAt: { lte: new Date() } },
      data: { plan: Plan.FREE, planExpiresAt: null },
    });
  }

  @Cron(CronExpression.EVERY_HOUR)
  async handleScheduledAnalysis() {
    const now = new Date();
    await this.expirePlans();
    const projects = await this.prisma.project.findMany({
      where: { isScheduled: true, analysisStatus: { in: [AnalysisStatus.IDLE, AnalysisStatus.FAILED] },
        OR: Object.entries(PLAN_UPDATE_INTERVALS).map(([plan, hours]) => ({
          user: { plan: plan as Plan },
          AND: [
            { OR: [{ lastAnalyzedAt: null }, { lastAnalyzedAt: { lte: subHours(now, hours) } }] },
            { OR: [{ lastAnalysisAttemptAt: null }, { lastAnalysisAttemptAt: { lte: subHours(now, hours) } }] },
          ],
        })),
      }, include: { user: true, tags: { where: { isActive: true } } },
    });
    for (const project of projects) {
      if (!project.tags.length || project.user.tagBalance < project.tags.length) continue;
      try { await this.queueProjectAnalysis(project.id); }
      catch { this.logger.warn(`[Cron] Не удалось поставить проект ${project.id} в очередь`); }
    }
  }

  private async initBrowser() {
    const host = this.configService.get<string>('PROXY_HOST') || '';
    const port = this.configService.get<string>('PROXY_PORT') || '';
    const user = this.configService.get<string>('PROXY_USERNAME') || '';
    const pass = this.configService.get<string>('PROXY_PASSWORD') || '';
    const sessionId = randomUUID().substring(0, 8);
    const dynamicUser = user ? `${user}-session-${sessionId}` : '';

    const args = [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-blink-features=AutomationControlled',
      '--blink-settings=imagesEnabled=false',
      '--disable-remote-fonts',
      '--disable-background-networking',
      '--disable-default-apps',
      '--disable-sync',
      '--mute-audio',
      '--no-first-run',
    ];

    if (host && port) {
      args.push(`--proxy-server=http://${host}:${port}`);
    }

    let browser: Awaited<ReturnType<typeof puppeteer.launch>> | undefined;
    try {
      browser = await puppeteer.launch({
        headless: true,
        timeout: 30000,
        protocolTimeout: 30000,
        ignoreDefaultArgs: ['--enable-automation'],
        args,
      });
      const page = await browser.newPage();
      page.setDefaultNavigationTimeout(45000);

      // Avoid downloading media while obtaining the public search session.
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        const resourceType = req.resourceType();
        const url = req.url().toLowerCase();

        // 1. Блокируем картинки, медиа, шрифты, CSS стили, texttrack и прочий мусор
        if (
          ['image', 'media', 'font', 'stylesheet', 'other', 'texttrack'].includes(
            resourceType,
          )
        ) {
          void req.abort().catch(() => undefined);
          return;
        }

        // 2. Блокируем сторонние трекеры и аналитику
        if (
          url.includes('google-analytics') ||
          url.includes('googletagmanager') ||
          url.includes('facebook') ||
          url.includes('adobedtm') ||
          url.includes('typekit') ||
          url.includes('sentry') ||
          url.includes('doubleclick') ||
          url.includes('demdex.net') ||
          url.includes('everesttech.net')
        ) {
          void req.abort().catch(() => undefined);
          return;
        }

        void req.continue().catch(() => undefined);
      });

      if (dynamicUser && pass) {
        await page.authenticate({ username: dynamicUser, password: pass });
      }
      return { browser, page, sessionId };
    } catch (err) {
      // A failure after launch (newPage/authentication) must not leak Chromium
      // across retries while the caller still has no instance to close.
      if (browser) await this.closeBrowser(browser);
      this.logger.error(`[Browser Launch Error] ${err.message}`);
      throw err;
    }
  }

  private async noteDenial(
    stage: BehanceStage,
    status: number | null,
    retry: number | null,
  ) {
    if (status !== 403 && status !== 429) return;
    const duration = pauseMs(stage, status, retry);
    const info = {
      event: 'behance_access_pause',
      stage,
      status,
      retryAfterMs: retry,
      duration,
    };
    if (!this.scraperQueue) {
      // The isolated launcher reads this fixed record without Redis credentials.
      console.error(JSON.stringify(info));
      return;
    }
    try {
      const applied = duration
        ? await scannerPause(this.scraperQueue, duration)
        : 0;
      const message = JSON.stringify({ ...info, applied });
      if (applied >= 1_200_000) this.logger.error(message);
      else this.logger.warn(message);
    } catch {
      // A failed Redis write must not turn a terminal HTTP denial into a retry.
      this.logger.error(JSON.stringify({ ...info, pauseWriteFailed: true }));
    }
  }

  private async navigationDenied(
    stage: BehanceStage,
    status: number | null,
    response: Awaited<ReturnType<Page['goto']>>,
  ) {
    let retry: number | null = null;
    if (status === 403 || status === 429) {
      try {
        retry = retryAfterMs(response?.headers()['retry-after']);
      } catch {
        /* Retain the original HTTP failure. */
      }
      await this.noteDenial(stage, status, retry);
    }
    return httpFailure(stage, status);
  }

  private async openSearchPage(page: Page) {
    let response: Awaited<ReturnType<Page['goto']>>;
    const diagnostic = observeNavigationFailure(
      page,
      { stage: 'session' },
      (entry) => this.logger.warn(JSON.stringify(entry)),
    );
    try {
      response = await page.goto('https://www.behance.net/search/projects', {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });
    } catch (error) {
      diagnostic.exception(error);
      throw new BehanceProviderError('session', null, 'NETWORK_ERROR');
    } finally {
      diagnostic.dispose();
    }
    if (!response?.ok()) {
      const status = response?.status() ?? null;
      diagnostic.httpFailure(response, status);
      throw await this.navigationDenied('session', status, response);
    }
  }

  private async closeBrowser(browser: Awaited<ReturnType<typeof puppeteer.launch>>) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        browser.close(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Chromium close timed out')), 5000);
        }),
      ]);
    } catch {
      // Kill only the Chromium instance launched for this scan when CDP hangs.
      try { browser.process?.()?.kill('SIGKILL'); } catch { /* Already exited. */ }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async fetchProjectStats(
    page: Page,
    behanceId: string,
    _bcpToken?: string,
    url = `https://www.behance.net/gallery/${behanceId}`,
  ) {
    // Compatibility for the read-only scanner smoke helper. Metadata now comes
    // from the ordinary public gallery; the old GraphQL token is not used.
    return this.fetchPublicProjectMetadata(page, url, behanceId);
  }

  private async fetchPublicProjectMetadata(page: Page, url: string, behanceId: string) {
    let response: Awaited<ReturnType<Page['goto']>>;
    const diagnostic = observeNavigationFailure(
      page,
      { stage: 'metadata', galleryId: behanceId },
      (entry) => this.logger.warn(JSON.stringify(entry)),
    );
    try {
      response = await page.goto(url, {
        waitUntil: 'domcontentloaded', timeout: 30000,
      });
    } catch (error) {
      diagnostic.exception(error);
      throw new BehanceProviderError('metadata', null, 'NETWORK_ERROR');
    } finally {
      diagnostic.dispose();
    }
    const status = response?.status() ?? null;
    if (!response?.ok()) {
      diagnostic.httpFailure(response, status);
      throw await this.navigationDenied('metadata', status, response);
    }
    try {
      await page.waitForSelector('[class*="ProjectInfo-sideBar-"] ul.js-project-tags[class*="ProjectInfo-projectTags-"]', { timeout: 10000 });
      const snapshot = await page.evaluate(extractPublicGalleryDom);
      return publicGalleryMetadata(status, snapshot, behanceId);
    } catch (error) {
      if (error instanceof BehanceProviderError) throw error;
      throw new BehanceProviderError('metadata', status, 'INVALID_PROJECT_METADATA');
    }
  }

  private readonly lastSearch = new WeakMap<Page, number>();

  private async searchProjectIds(
    page: Page,
    tagName: string,
    bcp: string,
  ): Promise<string[]> {
    const previous = this.lastSearch.get(page);
    if (previous !== undefined) {
      const wait = previous + 1500 - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    }
    this.lastSearch.set(page, Date.now());
    const query = `query Search($query: query) { search(query: $query, type: PROJECT, first: 100) { nodes { ... on Project { id } } } }`;
    let response: Awaited<ReturnType<typeof requestBehanceGraphql>>;
    try {
      response = await page.evaluate(requestBehanceGraphql, {
        query, variables: { query: tagName }, token: bcp,
      });
    } catch {
      throw new BehanceProviderError('search', null, 'NETWORK_ERROR');
    }
    await this.noteDenial(
      'search',
      response.status,
      response.retryAfterMs ?? null,
    );
    return parseSearchProjectIds(response);
  }

  async importCaseLogic(projectId: string, url: string, userId: string, tags?: string[], options?: ImportOptions, importQueuedAt?: number) {
    let importOptions: ImportOptions | undefined;
    try { importOptions = normalizeImportOptions(options); }
    catch { throw new BadRequestException('Некорректные параметры обновления тегов'); }
    if (importOptions && normalizeTags(tags || []).length) throw new BadRequestException('Нельзя совмещать обновление тегов проекта и кастомные теги');
    if (importOptions && (!Number.isSafeInteger(importQueuedAt) || !importQueuedAt || importQueuedAt <= 0)) throw new BadRequestException('Не удалось подтвердить время задачи обновления');
    const completionGuard = importOptions ? { OR: [{ lastAnalyzedAt: null }, { lastAnalyzedAt: { lt: new Date(importQueuedAt!) } }] } : {};
    this.logger.log(`[Import] Начало импорта: ${url}`);
    if (importOptions) {
      const claimed = await this.prisma.project.updateMany({ where: { id: projectId, userId, ...completionGuard }, data: { analysisStatus: AnalysisStatus.PROCESSING } });
      if (!claimed.count) return;
    } else {
      await this.prisma.project.update({ where: { id: projectId }, data: { analysisStatus: AnalysisStatus.PROCESSING } });
    }

    let attempt = 0;
    let success = false;
    let lastFailure: unknown;

    while (!success && attempt < this.MAX_RETRIES) {
      attempt++;
      let instance: any = null;
      try {
        instance = await this.initBrowser();
        const behanceIdFromUrl = url.match(/gallery\/([0-9]+)/)?.[1];
        if (!behanceIdFromUrl) throw new Error('ID кейса не найден в URL');

        const data = await this.fetchProjectStats(instance.page, behanceIdFromUrl, undefined, url);

        if (!data) throw new Error('Пустой ответ от Behance API');
        let nativeSelection: NativeSelection | undefined;
        if (importOptions) {
          let nativeTags: string[];
          try { nativeTags = normalizeNativeSelectionTags(data.tags.map(tag => tag.title)); }
          catch { throw new BadRequestException('Не удалось подтвердить теги проекта'); }
          const expected = importOptions.expectedNativeTags;
          if (expected && JSON.stringify([...expected].sort()) !== JSON.stringify([...nativeTags].sort())) {
            throw new BadRequestException('Теги проекта изменились. Обновление остановлено; прежний набор сохранён. Проверки не списаны.');
          }
          nativeSelection = { replaceNativeSelectionOnSuccess: true, nativeTags: expected ? [...expected] : nativeTags };
        }

        const imported = await this.prisma.$transaction(async (tx) => {
          const projectData = {
              behanceId: String(data.id),
              title: data.name,
              analysisStatus: AnalysisStatus.IDLE,
              analysisError: null,
              ...(data.stats.views ? { views: data.stats.views.all } : {}),
              ...(data.stats.appreciations ? { appreciations: data.stats.appreciations.all } : {}),
              ...(data.stats.comments ? { comments: data.stats.comments.all } : {}),
          };
          if (nativeSelection) {
            const updated = await tx.project.updateMany({ where: { id: projectId, userId, ...completionGuard }, data: projectData });
            if (!updated.count) return false;
          } else {
            await tx.project.update({ where: { id: projectId, userId }, data: projectData });
          }
          if (!nativeSelection && Array.isArray(data.tags)) {
            const names = normalizeTags(data.tags.map((t) => t.title));
            const ids = await resolveTagIds(tx, names);
            for (const name of names) {
              const tagId = ids.get(name)!;
              await tx.projectTag.upsert({
                where: { projectId_tagId: { projectId, tagId } },
                update: {},
                create: { projectId, tagId },
              });
            }
          }
          return true;
        });

        success = true;
        if (imported === false) continue;
        this.logger.log(`[Import] ✅ Успешно импортирован кейс: ${data.name}`);
        try { await this.queueProjectAnalysis(projectId, userId, tags, nativeSelection, importOptions ? importQueuedAt : undefined); }
        catch (error) {
          const failureData = {
            analysisStatus: AnalysisStatus.FAILED,
            analysisError: error instanceof BadRequestException ? error.message : 'Проект импортирован, но анализ не запущен. Повторите позже.',
          };
          if (importOptions) await this.prisma.project.updateMany({ where: { id: projectId, userId, ...completionGuard }, data: failureData });
          else await this.prisma.project.update({ where: { id: projectId }, data: failureData });
        }
      } catch (e) {
        lastFailure = e;
        this.logger.warn(
          `[Import Fail] Попытка ${attempt}/${this.MAX_RETRIES}: ${e.message}`,
        );
        if ((e instanceof BehanceProviderError && e.terminal) || e instanceof BadRequestException) break;
        await new Promise((r) => setTimeout(r, 3000 * attempt));
      } finally {
        if (instance?.browser) {
          await this.closeBrowser(instance.browser);
        }
      }
    }

    if (!success) {
      const failureData = { analysisStatus: AnalysisStatus.FAILED, analysisError: lastFailure instanceof BadRequestException ? lastFailure.message : providerUserError(lastFailure, 'Не удалось импортировать проект. Повторите импорт.') };
      if (importOptions) {
        const failed = await this.prisma.project.updateMany({ where: { id: projectId, userId, ...completionGuard }, data: failureData });
        if (!failed.count) return;
      } else {
        await this.prisma.project.update({ where: { id: projectId }, data: failureData });
      }
      await this.events?.record('SCAN_FAILED', userId, projectId, 'import', `import-failed:${projectId}:${Date.now()}`);
      this.logger.error(
        `[Import Fatal] Не удалось импортировать проект ${projectId} после ${attempt} попыток`,
      );
    }
  }

  async analyzeProjectPositions(projectId: string, customTags?: string[], queuedAt = Date.now(), initiatedByUser = false, selection?: NativeSelection, partial?: PartialScan, confirmed?: ConfirmedImport) {
    let nativeSelection: NativeSelection | undefined;
    try { nativeSelection = selection === undefined ? undefined : normalizeNativeSelection(selection); }
    catch { throw new BadRequestException('Некорректные параметры обновления тегов'); }
    if (nativeSelection && normalizeTags(customTags || []).length) throw new BadRequestException('Нельзя совмещать обновление тегов проекта и кастомные теги');
    this.logger.log(`[Analyze] >>> СТАРТ: ${projectId}`);
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      include: { user: true, tags: { where: { isActive: true }, include: { tag: true } } },
    });

    if (!project || project.behanceId?.startsWith('pending-')) return;
    if (project.lastAnalyzedAt && project.lastAnalyzedAt.getTime() >= queuedAt) return;

    const claim = {
      id: projectId, userId: project.userId, lastAnalysisAttemptAt: new Date(queuedAt),
      analysisStatus: { in: [AnalysisStatus.PENDING, AnalysisStatus.PROCESSING] },
    };
    if (confirmed && (!initiatedByUser || nativeSelection || partial || customTags ||
        !confirmed.owner || confirmed.owner !== project.userId || project.lastAnalysisAttemptAt?.getTime() !== queuedAt ||
        (project.analysisStatus !== AnalysisStatus.PENDING && project.analysisStatus !== AnalysisStatus.PROCESSING))) return;
    if (partial && (!initiatedByUser || nativeSelection || customTags || project.userId !== partial.owner ||
        project.lastAnalysisAttemptAt?.getTime() !== queuedAt ||
        (project.analysisStatus !== AnalysisStatus.PENDING && project.analysisStatus !== AnalysisStatus.PROCESSING))) return;
    const dbTags = project.tags.map((pt) => pt.tag.name) || [];
    if (partial) {
      try { validateSubset(partial.selected, dbTags); }
      catch {
        await this.prisma.project.updateMany({ where: claim, data: {
          analysisStatus: AnalysisStatus.FAILED, analysisError: 'Состав тегов изменился. Обновите список. Проверки не списаны.',
        } });
        return;
      }
    }
    const invalidQuote = confirmed && (confirmed.cost !== confirmed.phrases.length ||
      !sameTags(normalizeTags(dbTags), confirmed.tracked) ||
      !sameTags(normalizeTags(confirmed.phrases), confirmed.phrases) ||
      (confirmed.custom.length > 0 && (project.user.plan === Plan.FREE ||
        (project.user.planExpiresAt && project.user.planExpiresAt.getTime() <= Date.now()))));
    if (invalidQuote) {
      await this.prisma.project.updateMany({ where: claim, data: { analysisStatus: AnalysisStatus.FAILED,
        analysisError: 'Состав или тариф изменился. Пересчитайте стоимость. Проверки не списаны.' } });
      return;
    }
    const combinedTags = confirmed ? confirmed.phrases : partial ? partial.selected : nativeSelection ? nativeSelection.nativeTags : normalizeTags(dbTags, customTags || []);
    const cost = combinedTags.length;
    if (cost === 0 || project.user.tagBalance < cost) {
      await this.prisma.project.updateMany({ where: partial || confirmed ? claim : { id: projectId }, data: {
        analysisStatus: AnalysisStatus.FAILED,
        analysisError: cost === 0 ? 'У проекта нет тегов. Повторите импорт.' : `Недостаточно проверок: нужно ${cost}, доступно ${project.user.tagBalance}.`,
      } });
      return;
    }
    if (partial || confirmed) {
      const current = await this.prisma.project.updateMany({ where: claim, data: { analysisStatus: AnalysisStatus.PROCESSING, analysisError: null } });
      if (!current.count) return;
    } else await this.prisma.project.update({ where: { id: projectId }, data: { analysisStatus: AnalysisStatus.PROCESSING, analysisError: null } });

    let attempt = 0;
    let success = false;
    let lastFailure: unknown;

    try {
      while (!success && attempt < this.MAX_RETRIES) {
        attempt++;
        let instance: any = null;
        try {
          instance = await this.initBrowser();

          const latestData = await this.fetchProjectStats(instance.page, project.behanceId, undefined, project.url || undefined);
          const metadataAt = new Date();
          if (confirmed && (!latestData || !sameTags(normalizeTags(latestData.tags.map(tag => tag.title)), confirmed.native))) {
            throw new BadRequestException('Теги Behance изменились. Повторите расчёт. Проверки не списаны.');
          }
          if (nativeSelection && (!latestData || JSON.stringify(normalizeNativeSelectionTags(latestData.tags.map(tag => tag.title)).sort()) !== JSON.stringify([...nativeSelection.nativeTags].sort()))) {
            throw new BadRequestException('Теги проекта изменились. Обновление остановлено; прежний набор сохранён. Проверки не списаны.');
          }
          // Metadata navigation may refresh public cookies. Open the normal
          // search page afterwards and use only its fresh same-session token.
          await this.openSearchPage(instance.page);
          await new Promise((r) => setTimeout(r, 3000));

          const cookies = await instance.page.cookies();
          let bcp = cookies.find((c: any) => c.name === 'bcp')?.value || '';
          if (!bcp) {
            bcp = await instance.page.evaluate(() => {
              const match = document.cookie.match(/bcp=([^;]+)/);
              return match ? match[1] : '';
            });
          }
          if (!bcp) {
            throw new BehanceProviderError('session', null, 'MISSING_SESSION');
          }
          this.logger.log('[Analyze] Сессия Behance получена');

          const results: Array<{ name: string; rank: number }> = [];
          // 2. Проверяем позиции по каждому тегу
          for (const tagName of combinedTags) {
            const searchData = await this.searchProjectIds(instance.page, tagName, bcp);

            const rank =
              searchData.indexOf(project.behanceId) !== -1
                ? searchData.indexOf(project.behanceId) + 1
                : -1;

            results.push({ name: tagName, rank });
          }
          await this.prisma.$transaction(async tx => {
            // A replayed BullMQ job must not charge or write measurements twice.
            const completed = await tx.project.updateMany({
              where: partial || confirmed ? claim : { id: projectId, OR: [{ lastAnalyzedAt: null }, { lastAnalyzedAt: { lt: new Date(queuedAt) } }] },
              data: { ...(!partial ? { lastAnalyzedAt: new Date() } : {}), analysisStatus: AnalysisStatus.IDLE, analysisError: null,
                ...(latestData ? { title: latestData.name || project.title,
                      ...(Array.isArray(latestData.tags)
                        ? {
                            publicTags: normalizeTags(
                              latestData.tags.map((tag) => tag.title),
                            ),
                            publicTagsAt: metadataAt,
                          }
                        : {}),
                  views: latestData.stats?.views?.all ?? project.views,
                  appreciations: latestData.stats?.appreciations?.all ?? project.appreciations,
                  comments: latestData.stats?.comments?.all ?? project.comments } : {}),
              },
            });
            if (completed.count !== 1) return;
            if (confirmed) {
              const active = await tx.projectTag.findMany({ where: { projectId, isActive: true }, include: { tag: true } });
              if (!sameTags(normalizeTags(active.map(t => t.tag.name)), confirmed.tracked)) {
                throw new BadRequestException('Состав тегов изменился. Проверки не списаны.');
              }
            }
            const charged = await tx.user.updateMany({
              where: { id: project.userId, tagBalance: { gte: cost } },
              data: { tagBalance: { decrement: cost } },
            });
            if (charged.count !== 1) throw new BadRequestException('Недостаточно проверок');
            if (nativeSelection) await replaceNativeSelection(tx, projectId, combinedTags);
            await tx.productEvent.createMany({ data: [{ name: 'SCAN_COMPLETED', userId: project.userId, entityId: projectId, source: initiatedByUser ? 'user' : 'scheduled', dedupeKey: `scan:${projectId}:${queuedAt}` }], skipDuplicates: true });
            // Remember unchecked public tags without recording a measurement.
            // A later import excludes them until they are explicitly restored.
            const skipped = confirmed?.skippedNative ?? [];
            const ids = await resolveTagIds(
              tx,
              partial ? [] : [...results.map((r) => r.name), ...skipped],
            );
            if (skipped.length) {
              await tx.projectTag.createMany({
                data: skipped.map((name) => ({
                  projectId,
                  tagId: ids.get(name)!,
                  isActive: false,
                  onChart: false,
                })),
                skipDuplicates: true,
              });
            }
            for (const result of results) {
              if (partial) {
                const tagId = project.tags.find(t => t.tag.name === result.name)!.tagId;
                const changed = await tx.projectTag.updateMany({
                  where: { projectId, tagId, isActive: true }, data: { currentRank: result.rank },
                });
                if (changed.count !== 1) throw new BadRequestException('Состав тегов изменился. Проверки не списаны.');
                await tx.tagPositionHistory.create({ data: { projectId, tagId, rank: result.rank } });
                continue;
              }
              const tagId = ids.get(result.name)!;
              await tx.projectTag.upsert({
                where: { projectId_tagId: { projectId, tagId } },
                update: {
                  currentRank: result.rank,
                  isActive: true,
                  ...(nativeSelection ? { onChart: true } : {}),
                },
                create: {
                  projectId,
                  tagId,
                  currentRank: result.rank,
                  ...(nativeSelection ? { onChart: true } : {}),
                },
              });
              await tx.tagPositionHistory.create({
                data: { projectId, tagId, rank: result.rank },
              });
            }
          });
          success = true;
        } catch (e) {
          lastFailure = e;
          this.logger.error(
            `[Analyze Fail] Попытка ${attempt}/${this.MAX_RETRIES}: ${e.message}`,
          );
          if ((e instanceof BehanceProviderError && e.terminal) || e instanceof BadRequestException) break;
          if (attempt < this.MAX_RETRIES) await new Promise((r) => setTimeout(r, 4000 * attempt));
        } finally {
          if (instance?.browser) {
            await this.closeBrowser(instance.browser);
          }
        }
      }
    } finally {
      const outcomeData = {
        analysisStatus: success ? AnalysisStatus.IDLE : AnalysisStatus.FAILED,
        analysisError: success ? null : lastFailure instanceof BadRequestException ? lastFailure.message : providerUserError(lastFailure, 'Не удалось получить данные Behance. Проверки не списаны. Повторите позже.'),
      };
      let failed = !success;
      if (partial || confirmed) {
        if (!success) {
          const updated = await this.prisma.project.updateMany({ where: claim, data: outcomeData });
          failed = updated.count === 1;
        }
      } else if (nativeSelection && !success) {
        const updated = await this.prisma.project.updateMany({ where: { id: projectId, OR: [{ lastAnalyzedAt: null }, { lastAnalyzedAt: { lt: new Date(queuedAt) } }] }, data: outcomeData });
        failed = updated.count === 1;
      } else await this.prisma.project.update({ where: { id: projectId }, data: outcomeData });
      if (failed) await this.events?.record('SCAN_FAILED', project.userId, projectId, failureSource(lastFailure), `scan-failed:${projectId}:${queuedAt}`);
    }
  }


  async queueProjectAnalysis(
    projectId: string,
    userId?: string,
    tags?: string[],
    selection?: NativeSelection,
    measurementRequestedAt?: number,
    subset?: { selected: string[]; revision: string },
  ) {
    let nativeSelection: NativeSelection | undefined;
    try { nativeSelection = selection === undefined ? undefined : normalizeNativeSelection(selection); }
    catch { throw new BadRequestException('Некорректные параметры обновления тегов'); }
    if (nativeSelection && !userId) throw new BadRequestException('Для обновления тегов нужен владелец проекта');
    if (nativeSelection && (!Number.isSafeInteger(measurementRequestedAt) || !measurementRequestedAt || measurementRequestedAt <= 0)) throw new BadRequestException('Не удалось подтвердить время задачи обновления');
    const whereClause: any = { id: projectId };
    if (userId) {
      whereClause.userId = userId;
    }

    const project = await this.prisma.project.findFirst({ where: whereClause, include: { user: true, tags: { where: { isActive: true }, include: { tag: true } } } });
    if (!project) throw new NotFoundException('Проект не найден');
    if (nativeSelection && project.lastAnalyzedAt && project.lastAnalyzedAt.getTime() >= measurementRequestedAt!) return { success: true, message: 'Результат этой задачи уже сохранён' };
    const customTags = normalizeTags(tags || []);
    if (nativeSelection && customTags.length) throw new BadRequestException('Нельзя совмещать обновление тегов проекта и кастомные теги');
    const now = Date.now();
    const cooldown = retryDelayMs(project.analysisError, project.lastAnalysisAttemptAt, now);
    if (cooldown > 0) throw new ConflictException(`Behance ограничил запросы. Подождите ${Math.ceil(cooldown / 1000)} с. Проверки не списаны.`);
    let partial: PartialScan | undefined;
    if (subset !== undefined) {
      if (!userId || userId !== project.userId || nativeSelection || tags || !subset ||
          !subset.revision || subset.revision !== project.updatedAt.toISOString()) {
        throw new ConflictException('Проект изменился. Обновите отчёт и выберите теги заново.');
      }
      partial = { owner: userId, selected: validateSubset(subset.selected, project.tags.map(pt => pt.tag.name)) };
    }
    const cost = partial ? partial.selected.length : nativeSelection ? nativeSelection.nativeTags.length : normalizeTags(project.tags.map(pt => pt.tag.name), customTags).length;
    if (customTags.length && project.user.plan === Plan.FREE) throw new BadRequestException('Кастомные теги доступны на платных тарифах');
    if (!cost) throw new BadRequestException('У проекта нет тегов. Повторите импорт.');
    if (project.user.tagBalance < cost) throw new BadRequestException(`Недостаточно проверок: нужно ${cost}, доступно ${project.user.tagBalance}`);
    const claimed = await this.prisma.project.updateMany({
      where: { id: projectId, ...(partial ? { userId: partial.owner, updatedAt: project.updatedAt } : {}), analysisStatus: { in: [AnalysisStatus.IDLE, AnalysisStatus.FAILED] }, ...(nativeSelection ? { OR: [{ lastAnalyzedAt: null }, { lastAnalyzedAt: { lt: new Date(measurementRequestedAt!) } }] } : {}) },
      data: { analysisStatus: AnalysisStatus.PENDING, analysisError: null, lastAnalysisAttemptAt: new Date(now) },
    });
    if (!claimed.count && partial) throw new ConflictException('Проект уже проверяется или изменился. Обновите отчёт.');
    if (!claimed.count) return { success: true, message: 'Проект уже в очереди' };
    try {
      await this.scraperQueue.add('analyze-project', { projectId, tags: customTags.length ? customTags : undefined, initiatedByUser: !!userId, ...(partial ? { partial } : {}), ...(nativeSelection ? { nativeSelection } : {}) },
        { jobId: partial ? `selected-${projectId}-${now}` : nativeSelection ? `analyze-native-${projectId}-${measurementRequestedAt}` : `analyze-${projectId}-${Date.now()}`, ...(partial ? { timestamp: now } : nativeSelection ? { timestamp: measurementRequestedAt } : {}), removeOnComplete: true, removeOnFail: 50 });
    } catch (error) {
      const failureData = {
        analysisStatus: AnalysisStatus.FAILED, analysisError: 'Очередь временно недоступна. Повторите позже.',
      };
      if (partial) await this.prisma.project.updateMany({ where: { id: projectId, userId: partial.owner, lastAnalysisAttemptAt: new Date(now), analysisStatus: AnalysisStatus.PENDING }, data: failureData });
      else if (nativeSelection) await this.prisma.project.updateMany({ where: { id: projectId, OR: [{ lastAnalyzedAt: null }, { lastAnalyzedAt: { lt: new Date(measurementRequestedAt!) } }] }, data: failureData });
      else await this.prisma.project.update({ where: { id: projectId }, data: failureData });
      throw new BadRequestException('Очередь временно недоступна. Повторите позже.');
    }

    return { success: true, message: 'Задача на анализ добавлена в очередь' };
  }

  async queueImportCase(url: string, userId: string, tags?: string[], options?: ImportOptions) {
    let importOptions: ImportOptions | undefined;
    try { importOptions = normalizeImportOptions(options); }
    catch { throw new BadRequestException('Некорректные параметры обновления тегов'); }
    const customTags = normalizeTags(tags || []);
    if (importOptions && customTags.length) throw new BadRequestException('Нельзя совмещать обновление тегов проекта и кастомные теги');
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new BadRequestException('Укажите ссылку на проект Behance'); }
    const behanceId = parsed.pathname.match(/^\/gallery\/(\d+)(?:\/|$)/)?.[1];
    if (!['http:', 'https:'].includes(parsed.protocol) || !['behance.net', 'www.behance.net'].includes(parsed.hostname.toLowerCase()) || !behanceId) {
      throw new BadRequestException('Нужна ссылка вида https://www.behance.net/gallery/123456/название');
    }
    const canonicalUrl = `https://www.behance.net${parsed.pathname}`;
    const result = await this.prisma.$transaction(async tx => {
      // A per-owner row lock makes slot checks safe under simultaneous imports.
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user) throw new NotFoundException('Пользователь не найден');
      if (customTags.length && user.plan === Plan.FREE) throw new BadRequestException('Кастомные теги доступны на платных тарифах');
        const existing = await tx.project.findUnique({
          where: { userId_behanceId: { userId, behanceId } },
        });
        if (existing && existing.userId !== userId)
          throw new NotFoundException('Проект не найден');
      if (existing && [AnalysisStatus.PENDING, AnalysisStatus.PROCESSING].includes(existing.analysisStatus as any)) return { project: existing, enqueue: false };
      if (!existing) {
        const count = await tx.project.count({ where: { userId } });
        const limit = user.plan === Plan.PRO_STREAM ? 10 : user.plan === Plan.DAILY_FRESH ? 3 : 1;
        if (count >= limit) throw new BadRequestException(`Лимит проектов (${limit}) исчерпан. Выберите другой тариф.`);
      }
      const data = { url: canonicalUrl, analysisStatus: AnalysisStatus.PENDING, analysisError: null, lastAnalysisAttemptAt: new Date() };
      const project = existing
        ? await tx.project.update({ where: { id: existing.id }, data })
        : await tx.project.create({ data: { ...data, behanceId, userId, title: 'Importing...' } });
      if (!existing) await tx.productEvent.createMany({ data: [{ name: 'PROJECT_ADDED', userId, entityId: project.id, dedupeKey: `project:${project.id}` }], skipDuplicates: true });
      return { project, enqueue: true };
    }).catch((error: unknown) => {
        // Never resolve a failed insert by looking up another account.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new ConflictException(
            'Не удалось сохранить проект. Обновите список проектов и повторите расчёт.',
          );
      }
      throw error;
    });
    if (result.enqueue) {
      try {
        await this.scraperQueue.add('import-project', { projectId: result.project.id, url: canonicalUrl, userId, tags: customTags.length ? customTags : undefined, ...(importOptions || {}) },
          { jobId: `import-${result.project.id}-${Date.now()}`, removeOnComplete: true, removeOnFail: 50 });
      } catch {
        await this.prisma.project.update({ where: { id: result.project.id }, data: {
          analysisStatus: AnalysisStatus.FAILED, analysisError: 'Не удалось запустить импорт. Повторите позже.',
        } });
        throw new BadRequestException('Очередь временно недоступна. Повторите позже.');
      }
    }
    return result.project;
  }

  async getSingleProjectAnalytics(projectId: string, userId: string) {
    if (projectId === DEMO_PROJECT_ID || projectId === 'demo') {
      return {
        activeProject: DEMO_SHOWCASE_PROJECT,
        plan: 'PRO_STREAM' as any,
        tagBalance: 9999,
        lastAnalyzedAt: new Date().toISOString(),
        tagsMatrix: DEMO_SHOWCASE_TAGS_MATRIX,
        suggestedTags: DEMO_SHOWCASE_SUGGESTED_TAGS,
        status: 'IDLE',
      };
    }

    const project = await this.prisma.project.findFirst({
      where: { id: projectId, userId },
      include: {
        user: true,
        savedIdeas: { select: { phrase: true }, orderBy: { phrase: 'asc' } },
        tags: { where: { isActive: true }, include: { tag: true }, orderBy: { tag: { name: 'asc' } } },
      },
    });

    if (!project) throw new NotFoundException('Проект не найден');

    // Получаем историю для расчета лучшего ранга и дельты
    const histories = await this.prisma.tagPositionHistory.findMany({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
    });

    const checkedAt = new Map<string, Date>();
    const previousCheckedAt = new Map<string, Date>();
    const historyByTag = new Map<string, number[]>();
    for (const h of histories) {
      if (!historyByTag.has(h.tagId)) {
        checkedAt.set(h.tagId, h.createdAt);
        historyByTag.set(h.tagId, []);
      } else if (historyByTag.get(h.tagId)!.length === 1) {
        previousCheckedAt.set(h.tagId, h.createdAt);
      }
      historyByTag.get(h.tagId)!.push(h.rank);
    }

    const tagsMatrix = project.tags.map((pt) => {
      const ranks = historyByTag.get(pt.tagId) || [];
      const validRanks = ranks.filter((r) => r > 0);
      const bestRank = validRanks.length > 0 ? Math.min(...validRanks) : null;
      const previousRank = ranks.length > 1 ? ranks[1] : null;
      let rankDelta: number | null = null;
      if (
        pt.currentRank &&
        pt.currentRank > 0 &&
        previousRank &&
        previousRank > 0
      ) {
        rankDelta = previousRank - pt.currentRank;
      }

      return {
        tag: pt.tag.name,
        checkedAt: checkedAt.get(pt.tagId),
        previousCheckedAt: previousCheckedAt.get(pt.tagId),
        currentRank: pt.currentRank,
        bestRank,
        previousRank,
        rankDelta,
        onChart: pt.onChart,
      };
    });

    // =========================================================================
    // УМНЫЙ СЕМАНТИЧЕСКИЙ ГЕНЕРАТОР ТЕГОВ (СЕМАНТИЧЕСКОЕ ЯДРО 50-100+ ТЕГОВ)
    // =========================================================================
    const existingTagNames = new Set(project.tags.map((t) => t.tag.name.toLowerCase().trim()));
    const suggestedTagsSet = new Set<string>();

    const rawContext = `${project.title || ''} ${project.url || ''} ${Array.from(existingTagNames).join(' ')}`.toLowerCase();

    // 1. ОПРЕДЕЛЯЕМ НИШУ И ТЕМАТИКУ КЕЙСА
    const isConstruction = /строител|stroitel|производств|proizvodstv|застройщ|девелоп|недвижим|nedvizhim|архитектур|construction|real estate|developer|architecture|building|industrial|manufacturing/.test(rawContext);
    const isAuto = /авто|auto|машин|тюнинг|dealership|car|drive|rental|vehicle|motors|дилер/.test(rawContext);
    const isFood = /ресторан|кафе|кофейн|еда|доставк|бар|меню|restaurant|cafe|coffee|food|bakery|bar|burger|pizza|kitchen/.test(rawContext);
    const isBeauty = /косметик|бьюти|одежд|мод|салон красот|парфюм|beauty|cosmetic|fashion|skincare|apparel|clothing|spa/.test(rawContext);
    const isWebUi = /сайт|лендинг|интернет-магазин|веб-дизайн|приложен|ui|ux|figma|landing|web|mobile app|website|dashboard|saas|app/.test(rawContext);
    const is3d = /3d|render|blender|cinema|cgi|motion|анимаци|рендер|моушн/.test(rawContext);
    const isMedical = /клиник|медицин|стоматолог|здоровь|врач|clinic|medical|dental|doctor|health|pharma/.test(rawContext);
    const isFintech = /банк|финтех|крипт|инвестиц|юрист|fintech|bank|crypto|finance|invest|legal|consulting/.test(rawContext);
    const isBranding = /логотип|logotip|брендбук|brendbuk|айдентик|ajdentik|фирменный стиль|firmennyj|brand|logo|identity|packaging|упаковк/.test(rawContext) || (!isWebUi && !is3d);

    const addTags = (list: string[]) => {
      for (const item of list) {
        const clean = item.trim().toLowerCase().replace(/^#/, '');
        if (clean && clean.length >= 2 && !existingTagNames.has(clean)) {
          suggestedTagsSet.add(clean);
        }
      }
    };

    // 2. БАЗОВЫЕ УСЛУГИ И ШИРОКИЕ ТЕГИ
    if (isBranding) {
      addTags([
        'логотип', 'фирменный стиль', 'брендбук', 'айдентика', 'разработка логотипа',
        'дизайн логотипа', 'логотип компании', 'фирменный стиль компании', 'брендбук компании',
        'айдентика бренда', 'разработка брендбука', 'гайдлайн', 'логотипы', 'логотип и айдентика',
        'логотип и фирменный стиль', 'полиграфия', 'векторная графика', 'типографика',
        'brand identity', 'logo design', 'branding', 'corporate identity', 'visual identity',
        'brand guideline', 'logotype', 'graphic design', 'logo designer', 'typography',
        'brand design', 'vector logo', 'minimalist logo', 'modern branding', 'creative logo',
        'dizajn logotipa', 'firmennyj stil', 'brendbuk', 'ajdentika', 'razrabotka logotipa', 'logotip'
      ]);
    }

    if (isWebUi) {
      addTags([
        'дизайн сайта', 'веб-дизайн', 'разработка сайта', 'landing page', 'лендинг',
        'дизайн интерфейса', 'мобильное приложение', 'ui/ux design', 'ux/ui', 'figma design',
        'дизайн лендинга', 'редизайн сайта', 'интернет-магазин', 'дизайн интернет-магазина',
        'web design', 'ui design', 'ux design', 'landing page design', 'mobile app design',
        'website redesign', 'dashboard design', 'design system', 'responsive design',
        'dizajn sajta', 'veb dizajn', 'lending', 'figma'
      ]);
    }

    // 3. НИШЕВЫЕ СВЯЗКИ (ПЕРЕМНОЖЕНИЕ УСЛУГА × НИША)
    if (isConstruction) {
      addTags([
        'строительная компания', 'строительство', 'логотип строительной компании',
        'фирменный стиль строительной компании', 'брендбук строительной компании',
        'айдентика строительной компании', 'логотип строительство', 'фирменный стиль строительство',
        'брендбук строительство', 'айдентика строительство', 'производство',
        'логотип производство', 'фирменный стиль производство', 'брендбук производство',
        'айдентика производство', 'застройщик', 'логотип застройщика', 'девелопмент',
        'логотип девелопмент', 'недвижимость', 'логотип недвижимость', 'архитектурное бюро',
        'construction logo', 'construction branding', 'construction brand identity',
        'real estate logo', 'real estate branding', 'industrial branding', 'manufacturing logo',
        'developer branding', 'building logo', 'engineering branding', 'architecture branding',
        'stroitelnaja kompanija', 'stroitelstvo', 'proizvodstvo', 'logotip stroitelnoj kompanii',
        'firmennyj stil stroitelnoj kompanii', 'logotip stroitelstvo'
      ]);
    }

    if (isAuto) {
      addTags([
        'автосалон', 'сайт автосалона', 'дизайн сайта автосалона', 'логотип автосалона',
        'фирменный стиль автосалона', 'аренда авто', 'сайт аренды авто', 'автосервис',
        'логотип автосервиса', 'тюнинг авто', 'автомобили', 'автодилер', 'продажа авто',
        'car dealership website', 'dealership web design', 'automotive website', 'car rental website',
        'automotive branding', 'car logo design', 'dealership ui/ux', 'car dealer app',
        'dealership branding', 'vehicle branding', 'car website design', 'motors branding',
        'sajt avtosalona', 'dizajn sajta avtosalona', 'avtosalon', 'avto', 'arenda avto'
      ]);
    }

    if (isFood) {
      addTags([
        'брендинг ресторана', 'логотип ресторана', 'айдентика ресторана', 'логотип кафе',
        'айдентика кафе', 'фирменный стиль ресторана', 'меню ресторана', 'упаковка еды',
        'дизайн упаковки', 'кофейня', 'логотип кофейни', 'айдентика кофейни', 'доставка еды',
        'restaurant branding', 'cafe branding', 'coffee shop branding', 'food packaging',
        'restaurant logo', 'coffee logo', 'food brand identity', 'menu design', 'packaging design',
        'brending restorana', 'logotip kafe', 'ajdentika kafe', 'kofejnja'
      ]);
    }

    if (isBeauty) {
      addTags([
        'брендинг косметики', 'дизайн косметики', 'упаковка косметики', 'логотип салона красоты',
        'айдентика салона красоты', 'фирменный стиль косметики', 'бьюти бренд', 'дизайн упаковки косметики',
        'бренд одежды', 'логотип одежды', 'айдентика бренда одежды', 'fashion branding',
        'beauty branding', 'cosmetics packaging', 'skincare branding', 'fashion logo',
        'cosmetics logo', 'beauty logo design', 'apparel branding', 'clothing brand identity',
        'brending kosmetiki', 'dizajn upakovki', 'salon krasoty', 'brend odezhdy'
      ]);
    }

    if (is3d) {
      addTags([
        '3d render', '3d modeling', 'blender 3d', 'cinema 4d render', 'octane render',
        '3d animation', 'cgi artist', 'motion graphics', 'motion design', '3d visualizer',
        'product visualization', '3d typography', 'character design', '3d illustration',
        '3д рендер', '3д моделирование', 'моушн дизайн', '3д визуализация', '3д графика'
      ]);
    }

    if (isMedical) {
      addTags([
        'логотип клиники', 'айдентика клиники', 'фирменный стиль клиники', 'логотип стоматологии',
        'айдентика стоматологии', 'медицинский брендинг', 'дизайн сайта клиники', 'медицинский центр',
        'clinic branding', 'dental logo', 'medical brand identity', 'healthcare branding',
        'dental branding', 'clinic logo design', 'medical logo', 'hospital branding'
      ]);
    }

    if (isFintech) {
      addTags([
        'финтех брендинг', 'логотип банка', 'айдентика финтех', 'дизайн финтех приложения',
        'крипто брендинг', 'логотип крипто', 'инвестиции брендинг', 'юридическая компания',
        'fintech branding', 'banking logo', 'crypto brand identity', 'fintech app design',
        'investment branding', 'financial logo', 'crypto branding', 'corporate identity fintech'
      ]);
    }

    // 4. ДОПОЛНИТЕЛЬНЫЙ ПАРСИНГ СЛОВ ИЗ НАЗВАНИЯ (СЛОВА ИЗ 2-3 СИМВОЛОВ И БОЛЕЕ)
    const titleWords = (project.title || '').toLowerCase().replace(/[^a-zа-я0-9\s]/gi, ' ').split(/\s+/).filter((w) => w.length >= 3);
    for (const w of titleWords) {
      if (!existingTagNames.has(w)) {
        suggestedTagsSet.add(w);
      }
    }

    const suggestedTags = Array.from(suggestedTagsSet).slice(0, 100);

    const { user: owner, ...activeProject } = project;
    return {
      activeProject,
      plan: owner.plan,
      tagBalance: owner.tagBalance,
      lastAnalyzedAt: project.lastAnalyzedAt,
      tagsMatrix,
      suggestedTags,
      status: project.analysisStatus,
      analysisError: project.analysisError,
    };
  }

  async getUserProjects(userId: string) {
    return await this.prisma.project.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      include: { tags: { where: { isActive: true }, include: { tag: true } } },
    });
  }

  async deleteProject(projectId: string, userId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, userId },
      include: { user: true },
    });

    if (!project) {
      throw new NotFoundException('Проект не найден или нет прав на удаление');
    }

    if (project.analysisStatus === AnalysisStatus.PENDING || project.analysisStatus === AnalysisStatus.PROCESSING) {
      throw new BadRequestException('Дождитесь завершения импорта или анализа');
    }

    // Проверка правила удаления для бесплатного тарифа (раз в 7 дней)
    if (project.user.plan === 'FREE') {
      const now = new Date();
      const createdAt = new Date(project.createdAt);
      const diffMs = now.getTime() - createdAt.getTime();
      const diffDays = diffMs / (1000 * 60 * 60 * 24);

      if (diffDays < 7) {
        const remainingDays = Math.ceil(7 - diffDays);
        throw new BadRequestException(
          `На бесплатном тарифе удаление кейса доступно раз в 7 дней. До следующего удаления осталось ${remainingDays} дн. Перейдите на тариф Daily Fresh или Pro Stream для мгновенного удаления.`,
        );
      }
    }

    return await this.prisma.project.delete({
      where: { id: projectId },
    });
  }

  async removeTagFromProject(projectId: string, userId: string, tagName: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, userId },
    });

    if (!project) {
      throw new NotFoundException('Проект не найден');
    }

    const tag = await this.prisma.tag.findUnique({
      where: { name: tagName },
    });

    if (!tag) {
      throw new NotFoundException('Тег не найден');
    }

    if ([AnalysisStatus.PENDING, AnalysisStatus.PROCESSING].includes(project.analysisStatus as any)) {
      throw new BadRequestException('Дождитесь завершения импорта или анализа');
    }
    // Keep an inactive relation so native tag synchronization cannot silently
    // re-add a tag the owner removed from monitoring.
    await this.prisma.projectTag.updateMany({
      where: {
        projectId,
        tagId: tag.id,
      },
      data: { isActive: false, onChart: false },
    });

    return { success: true, message: `Тег #${tagName} удален из активного мониторинга проекта` };
  }

  async getProjectAnalyticsHistory(projectId: string, userId: string) {
    if (projectId === DEMO_PROJECT_ID || projectId === 'demo') {
      return { success: true, analytics: getDemoShowcaseHistory() };
    }

    const project = await this.prisma.project.findFirst({
      where: { id: projectId, userId },
      include: { tags: { where: { isActive: true }, include: { tag: true } } },
    });

    if (!project) {
      throw new NotFoundException('Проект не найден');
    }

    const history = await this.prisma.tagPositionHistory.findMany({
      where: { projectId },
      include: { tag: true },
      orderBy: { createdAt: 'asc' },
    });

    const formatted: Record<string, Array<{ date: string; rank: number }>> = {};
    for (const entry of history) {
      const tagName = entry.tag.name;
      const dateStr = entry.createdAt.toISOString().split('T')[0];
      if (!formatted[tagName]) formatted[tagName] = [];

      const existingIdx = formatted[tagName].findIndex((item) => item.date === dateStr);
      if (existingIdx !== -1) {
        formatted[tagName][existingIdx].rank = entry.rank;
      } else {
        formatted[tagName].push({ date: dateStr, rank: entry.rank });
      }
    }

    return { success: true, analytics: formatted };
  }

  async toggleTagOnChart(
    projectId: string,
    userId: string,
    tagName: string,
    state: boolean,
  ) {
    if (projectId === DEMO_PROJECT_ID || projectId === 'demo') {
      return { success: true };
    }

    const project = await this.prisma.project.findFirst({
      where: { id: projectId, userId },
    });

    if (!project) {
      throw new NotFoundException('Проект не найден');
    }

    const tag = await this.prisma.tag.findUnique({ where: { name: tagName } });
    if (!tag) throw new NotFoundException('Тег не найден');

    return await this.prisma.projectTag.update({
      where: { projectId_tagId: { projectId, tagId: tag.id } },
      data: { onChart: state },
    });
  }

  async updateIdeas(
    projectId: string,
    userId: string,
    action: 'save' | 'remove',
    phrases: string[],
  ) {
    const names = normalizeTags(phrases);
    if (
      !names.length ||
      names.some(
        (name) => [...name].length > 120 || /[\p{Cc}\p{Cf}]/u.test(name),
      )
    ) {
      throw new BadRequestException('Проверьте список фраз.');
    }
    return this.prisma.$transaction(async (tx) => {
      // The lock bounds concurrent requests without touching project revision or scans.
      const rows = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "Project" WHERE id = ${projectId} AND "userId" = ${userId} FOR UPDATE`;
      if (!rows.length) throw new NotFoundException('Проект не найден');
      if (action === 'remove') {
        await tx.projectIdea.deleteMany({
          where: { projectId, phrase: { in: names } },
        });
      } else {
        await tx.projectIdea.createMany({
          data: names.map((phrase) => ({ projectId, phrase })),
          skipDuplicates: true,
        });
        if ((await tx.projectIdea.count({ where: { projectId } })) > 500) {
          throw new BadRequestException(
            'Можно отложить до 500 фраз на проект.',
          );
        }
      }
      const saved = await tx.projectIdea.findMany({
        where: { projectId },
        select: { phrase: true },
        orderBy: { phrase: 'asc' },
      });
      return { projectId, savedIdeas: saved.map((row) => row.phrase) };
    });
  }

  async setProjectLabel(id: string, userId: string, isCompetitor: boolean) {
    const changed = await this.prisma.project.updateMany({
      where: { id, userId },
      data: { isCompetitor },
    });
    if (!changed.count) throw new NotFoundException('Проект не найден');
    return { id, isCompetitor };
  }

  async toggleSchedule(projectId: string, userId: string, state: boolean) {
    if (projectId === DEMO_PROJECT_ID || projectId === 'demo') {
      return DEMO_SHOWCASE_PROJECT;
    }

    const project = await this.prisma.project.findFirst({
      where: { id: projectId, userId },
    });

    if (!project) {
      throw new NotFoundException('Проект не найден');
    }

    return await this.prisma.project.update({
      where: { id: projectId },
      data: { isScheduled: state },
    });
  }

  async toggleAllTagsOnChart(
    projectId: string,
    userId: string,
    state: boolean,
  ) {
    if (projectId === DEMO_PROJECT_ID || projectId === 'demo') {
      return { count: DEMO_SHOWCASE_TAGS_MATRIX.length };
    }

    const project = await this.prisma.project.findFirst({
      where: { id: projectId, userId },
    });

    if (!project) {
      throw new NotFoundException('Проект не найден');
    }

    return await this.prisma.projectTag.updateMany({
      where: { projectId },
      data: { onChart: state },
    });
  }

  async getDemoProject() {
    return DEMO_SHOWCASE_PROJECT;
  }

  async getAnalytics(userId: string) {
    const projectTags = await this.prisma.projectTag.findMany({
      where: { project: { userId }, isActive: true },
      include: { project: true, tag: true },
    });

    const tagsMap: Record<string, any> = {};
    for (const pt of projectTags) {
      const name = pt.tag.name;
      if (!tagsMap[name]) {
        tagsMap[name] = {
          tag: name,
          totalViews: 0,
          totalAppreciations: 0,
          totalComments: 0,
          count: 0,
          currentRank: pt.currentRank,
          onChart: pt.onChart,
        };
      }
      tagsMap[name].totalViews += pt.project.views;
      tagsMap[name].totalAppreciations += pt.project.appreciations;
      tagsMap[name].totalComments += pt.project.comments;
      tagsMap[name].count += 1;
    }

    const activeProject = await this.prisma.project.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      include: { tags: { where: { isActive: true }, include: { tag: true } } },
    });

    return {
      user: { id: userId },
      activeProject,
      tagsMatrix: Object.values(tagsMap),
    };
  }

  // --- РАСШИРЕННАЯ АНАЛИТИКА ДЛЯ ДАШБОРДА ---

  async getDashboardSummary(userId: string) {
    const projects = await this.prisma.project.findMany({
      where: { userId },
      include: {
        tags: { where: { isActive: true }, include: { tag: true } },
      },
    });

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        plan: true,
        tagBalance: true,
        planExpiresAt: true,
      },
    });

    let totalViews = 0;
    let totalAppreciations = 0;
    let totalComments = 0;
    let top10Count = 0;
    let top50Count = 0;
    let top100Count = 0;
    let unrankedCount = 0;
    const rankedRanks: number[] = [];
    const uniqueTags = new Set<string>();
    const topTags: Array<{ tag: string; rank: number; projectTitle: string }> =
      [];

    for (const p of projects) {
      totalViews += p.views;
      totalAppreciations += p.appreciations;
      totalComments += p.comments;

      for (const pt of p.tags) {
        uniqueTags.add(pt.tag.name);
        if (pt.currentRank && pt.currentRank > 0) {
          rankedRanks.push(pt.currentRank);
          if (pt.currentRank <= 10) top10Count++;
          if (pt.currentRank <= 50) top50Count++;
          if (pt.currentRank <= 100) top100Count++;

          topTags.push({
            tag: pt.tag.name,
            rank: pt.currentRank,
            projectTitle: p.title,
          });
        } else {
          unrankedCount++;
        }
      }
    }

    topTags.sort((a, b) => a.rank - b.rank);
    const bestPerformingTags = topTags.slice(0, 5);

    const averageRank =
      rankedRanks.length > 0
        ? Math.round(
            (rankedRanks.reduce((sum, r) => sum + r, 0) / rankedRanks.length) *
              10,
          ) / 10
        : null;

    const bestRank = rankedRanks.length > 0 ? Math.min(...rankedRanks) : null;

    return {
      user,
      totalProjects: projects.length,
      totalTags: uniqueTags.size,
      totalViews,
      totalAppreciations,
      totalComments,
      rankDistribution: {
        top10: top10Count,
        top50: top50Count,
        top100: top100Count,
        unranked: unrankedCount,
      },
      averageRank,
      bestRank,
      bestPerformingTags,
    };
  }

  async getProjectsOverview(userId: string) {
    const projects = await this.prisma.project.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      include: {
        tags: { where: { isActive: true }, include: { tag: true } },
      },
    });

    return projects.map((p) => {
      const ranked = p.tags
        .map((pt) => pt.currentRank)
        .filter((r): r is number => r !== null && r > 0);

      const top10Count = ranked.filter((r) => r <= 10).length;
      const top50Count = ranked.filter((r) => r <= 50).length;
      const bestRank = ranked.length > 0 ? Math.min(...ranked) : null;
      const averageRank =
        ranked.length > 0
          ? Math.round(
              (ranked.reduce((a, b) => a + b, 0) / ranked.length) * 10,
            ) / 10
          : null;

      return {
        id: p.id,
        behanceId: p.behanceId,
        isCompetitor: p.isCompetitor,
        title: p.title,
        url: p.url,
        views: p.views,
        appreciations: p.appreciations,
        comments: p.comments,
        isScheduled: p.isScheduled,
        lastAnalyzedAt: p.lastAnalyzedAt,
        analysisStatus: p.analysisStatus,
        createdAt: p.createdAt,
        totalTags: p.tags.length,
        top10Count,
        top50Count,
        bestRank,
        averageRank,
      };
    });
  }
}
