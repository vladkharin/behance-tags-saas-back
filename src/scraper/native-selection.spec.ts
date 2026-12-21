import type { Prisma } from '@prisma/client';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Queue, Job } from 'bullmq';
import type { PrismaService } from '../prisma/prisma.service';
import type { EventsService } from '../events/events.service';
import { ScraperService } from './scraper.service';
import { ScraperProcessor } from './scraper.processor';
import type { ScraperJobData } from './scraper.processor';
import { BehanceProviderError } from './behance-response';
import {
  normalizeImportOptions,
  normalizeNativeSelection,
  normalizeNativeSelectionTags,
  replaceNativeSelection,
} from './native-selection';

describe('Internal native selection contract', () => {
  it('uses the existing canonical tag identity without changing phrases', () => {
    expect(
      normalizeNativeSelectionTags([
        ' # Brand   Identity ',
        'brand identity',
        'UI / UX',
      ]),
    ).toEqual(['brand identity', 'ui / ux']);
  });

  it.each([
    undefined,
    null,
    'design',
    [],
    [''],
    ['#  '],
    ['design', null],
    ['design', {}],
    Array.from({ length: 11 }, (_, i) => `tag ${i}`),
    Array(1),
  ])('rejects invalid native tag lists: %p', (input) => {
    expect(() => normalizeNativeSelectionTags(input)).toThrow();
  });

  it('accepts ten unique tags and returns a defensive copy', () => {
    const input = Array.from({ length: 10 }, (_, i) => `Tag ${i}`);
    const result = normalizeNativeSelectionTags(input);
    expect(result).toHaveLength(10);
    result[0] = 'changed';
    expect(input[0]).toBe('Tag 0');
  });

  it('keeps ordinary import options absent and carries a normalized expectation', () => {
    expect(normalizeImportOptions(undefined)).toBeUndefined();
    expect(normalizeImportOptions({})).toBeUndefined();
    expect(
      normalizeImportOptions({
        replaceNativeSelectionOnSuccess: true,
        expectedNativeTags: [' # UI   UX '],
      }),
    ).toEqual({
      replaceNativeSelectionOnSuccess: true,
      expectedNativeTags: ['ui ux'],
    });
  });

  it.each([
    null,
    true,
    [],
    { replaceNativeSelectionOnSuccess: false },
    { replaceNativeSelectionOnSuccess: 'true' },
    { expectedNativeTags: ['design'] },
    { replaceNativeSelectionOnSuccess: true, expectedNativeTags: [] },
    { replaceNativeSelectionOnSuccess: true, nativeTags: ['design'] },
    { replaceNativeSelectionOnSuccess: true, untrusted: 'value' },
  ])('rejects implicit or malformed import options: %p', (input) => {
    expect(() => normalizeImportOptions(input)).toThrow();
  });

  it('accepts only the explicit measured-native payload shape', () => {
    expect(
      normalizeNativeSelection({
        replaceNativeSelectionOnSuccess: true,
        nativeTags: ['Design', '#design', ' UI UX '],
      }),
    ).toEqual({
      replaceNativeSelectionOnSuccess: true,
      nativeTags: ['design', 'ui ux'],
    });
  });

  it.each([
    undefined,
    null,
    {},
    { nativeTags: ['design'] },
    { replaceNativeSelectionOnSuccess: false, nativeTags: ['design'] },
    { replaceNativeSelectionOnSuccess: 'true', nativeTags: ['design'] },
    { replaceNativeSelectionOnSuccess: true, nativeTags: [] },
    { replaceNativeSelectionOnSuccess: true, nativeTags: ['design'], extra: 1 },
    Object.create({
      replaceNativeSelectionOnSuccess: true,
      nativeTags: ['design'],
    }) as unknown,
  ])('rejects unsafe analysis payloads: %p', (input) => {
    expect(() => normalizeNativeSelection(input)).toThrow();
  });

  it('only deactivates out-of-set rows in the selected project', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 7 });
    const tx = {
      projectTag: { updateMany },
    } as unknown as Pick<Prisma.TransactionClient, 'projectTag'>;
    await replaceNativeSelection(tx, 'fixture-project', ['Design', 'UI UX']);
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        projectId: 'fixture-project',
        tag: { name: { notIn: ['design', 'ui ux'] } },
        OR: [{ isActive: true }, { onChart: true }],
      },
      data: { isActive: false, onChart: false },
    });
  });

  it('does not perform any write for an invalid list or project', async () => {
    const updateMany = jest.fn();
    const tx = {
      projectTag: { updateMany },
    } as unknown as Pick<Prisma.TransactionClient, 'projectTag'>;
    await expect(
      replaceNativeSelection(tx, 'fixture-project', []),
    ).rejects.toThrow();
    await expect(replaceNativeSelection(tx, '', ['design'])).rejects.toThrow();
    expect(updateMany).not.toHaveBeenCalled();
  });
});

const PROJECT = 'selection-fixture-project';
const OTHER_PROJECT = 'untouched-fixture-project';
const OWNER = 'selection-fixture-owner';
const BEHANCE = '123456789';
const PUBLIC_URL = `https://www.behance.net/gallery/${BEHANCE}/Fixture`;
const PREVIOUS = new Date('2026-12-10T10:00:00Z');
const NOW = new Date('2026-12-12T10:00:00Z');
const OLD_TAGS = [
  'shared 1',
  'shared 2',
  'shared 3',
  ...Array.from({ length: 7 }, (_, i) => `old ${i + 4}`),
];
const NATIVE_TAGS = [
  ...OLD_TAGS.slice(0, 3),
  ...Array.from({ length: 7 }, (_, i) => `native ${i + 4}`),
];
type SelectedRow = {
  projectId: string;
  tagId: string;
  name: string;
  currentRank: number;
  isActive: boolean;
  onChart: boolean;
};
type FixtureProject = {
  id: string;
  userId: string;
  behanceId: string;
  url: string;
  title: string;
  analysisStatus: string;
  analysisError: string | null;
  lastAnalyzedAt: Date | null;
  lastAnalysisAttemptAt: Date | null;
  views: number;
  appreciations: number;
  comments: number;
};
type State = {
  project: FixtureProject;
  balance: number;
  tags: Record<string, { id: string; name: string }>;
  rows: SelectedRow[];
  history: Array<{
    projectId: string;
    tagId: string;
    rank: number;
    createdAt: Date;
  }>;
  events: Array<{ name: string; dedupeKey: string }>;
};
type ProjectWrite = {
  where: { id: string };
  data: Partial<FixtureProject>;
};
type ProjectClaim = ProjectWrite & {
  where: {
    id: string;
    userId?: string;
    analysisStatus?: { in: string[] };
    OR?: Array<{ lastAnalyzedAt: null | { lt: Date } }>;
  };
};

/** A staged fake transaction exposes accidental writes before the final commit. */
function selectionWorkflow() {
  const allTags = [...new Set([...OLD_TAGS, ...NATIVE_TAGS])];
  let state: State = {
    project: {
      id: PROJECT,
      userId: OWNER,
      behanceId: BEHANCE,
      url: PUBLIC_URL,
      title: 'Previous fixture title',
      analysisStatus: 'FAILED',
      analysisError: 'Previous fixture failure',
      lastAnalyzedAt: PREVIOUS,
      lastAnalysisAttemptAt: PREVIOUS,
      views: 100,
      appreciations: 10,
      comments: 2,
    },
    balance: 100,
    tags: Object.fromEntries(
      allTags.map((name, i) => [name, { id: `tag-${i}`, name }]),
    ),
    rows: allTags.map((name, i) => ({
      projectId: PROJECT,
      tagId: `tag-${i}`,
      name,
      currentRank: i + 1,
      isActive: OLD_TAGS.includes(name),
      onChart: OLD_TAGS.includes(name),
    })),
    history: Array.from({ length: 516 }, (_, i) => ({
      projectId: PROJECT,
      tagId: `tag-${i % 10}`,
      rank: (i % 100) + 1,
      createdAt: PREVIOUS,
    })),
    events: [],
  };
  state.rows.push({
    projectId: OTHER_PROJECT,
    tagId: state.tags['old 4'].id,
    name: 'old 4',
    currentRank: 42,
    isActive: true,
    onChart: true,
  });
  const initial = structuredClone(state);
  const writes: Array<{ operation: string; transaction: boolean }> = [];
  let failHistory = false;
  let completeOnQueueRead = false;
  const projectView = (value: State) => ({
    ...structuredClone(value.project),
    user: { id: OWNER, plan: 'FREE', tagBalance: value.balance },
    tags: value.rows
      .filter((row) => row.projectId === PROJECT && row.isActive)
      .map((row) => ({ ...row, tag: { name: row.name } })),
  });
  const ports = (get: () => State, transaction: boolean) => ({
    $queryRaw: jest.fn().mockResolvedValue([{ id: OWNER }]),
    project: {
      findUnique: jest.fn(() => Promise.resolve(projectView(get()))),
      findFirst: jest.fn(() => {
        const view = projectView(get());
        if (completeOnQueueRead) {
          completeOnQueueRead = false;
          get().project.lastAnalyzedAt = NOW;
          get().project.analysisStatus = 'IDLE';
        }
        return Promise.resolve(view);
      }),
      count: jest.fn().mockResolvedValue(1),
      update: jest.fn(({ where, data }: ProjectWrite) => {
        if (where.id !== PROJECT) throw new Error('Unexpected project write');
        writes.push({ operation: 'project.update', transaction });
        Object.assign(get().project, data);
        return Promise.resolve(projectView(get()));
      }),
      updateMany: jest.fn(({ where, data }: ProjectClaim) => {
        const current = get().project;
        if (where.id !== PROJECT) throw new Error('Unexpected project claim');
        if (where.userId && where.userId !== OWNER)
          return Promise.resolve({ count: 0 });
        if (
          where.analysisStatus &&
          !where.analysisStatus.in.includes(current.analysisStatus)
        )
          return Promise.resolve({ count: 0 });
        if (
          where.OR &&
          !where.OR.some(({ lastAnalyzedAt }) =>
            lastAnalyzedAt === null
              ? current.lastAnalyzedAt === null
              : current.lastAnalyzedAt !== null &&
                current.lastAnalyzedAt < lastAnalyzedAt.lt,
          )
        )
          return Promise.resolve({ count: 0 });
        writes.push({ operation: 'project.updateMany', transaction });
        Object.assign(current, data);
        return Promise.resolve({ count: 1 });
      }),
    },
    user: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          id: OWNER,
          plan: 'FREE',
          tagBalance: get().balance,
        }),
      ),
      updateMany: jest.fn(
        ({
          where,
          data,
        }: {
          where: { id: string; tagBalance: { gte: number } };
          data: { tagBalance: { decrement: number } };
        }) => {
          if (where.id !== OWNER) throw new Error('Unexpected credit owner');
          if (get().balance < where.tagBalance.gte)
            return Promise.resolve({ count: 0 });
          writes.push({ operation: 'user.charge', transaction });
          get().balance -= data.tagBalance.decrement;
          return Promise.resolve({ count: 1 });
        },
      ),
    },
    tag: {
      createMany: jest.fn(({ data }: { data: { name: string }[] }) => {
        writes.push({ operation: 'tag.createMany', transaction });
        for (const { name } of data)
          get().tags[name] ??= {
            id: `tag-${Object.keys(get().tags).length}`,
            name,
          };
        return Promise.resolve({ count: data.length });
      }),
      findMany: jest.fn(({ where }: { where: { name: { in: string[] } } }) =>
        Promise.resolve(where.name.in.map((name) => get().tags[name])),
      ),
    },
    projectTag: {
      updateMany: jest.fn(
        ({
          where,
          data,
        }: {
          where: {
            projectId: string;
            tag: { name: { notIn: string[] } };
            OR: Array<{ isActive?: true; onChart?: true }>;
          };
          data: { isActive: false; onChart: false };
        }) => {
          writes.push({ operation: 'projectTag.deactivate', transaction });
          let count = 0;
          for (const row of get().rows) {
            if (
              row.projectId === where.projectId &&
              !where.tag.name.notIn.includes(row.name) &&
              (row.isActive || row.onChart)
            ) {
              Object.assign(row, data);
              count++;
            }
          }
          return Promise.resolve({ count });
        },
      ),
      upsert: jest.fn(
        ({
          where,
          update,
          create,
        }: {
          where: { projectId_tagId: { projectId: string; tagId: string } };
          update: Partial<SelectedRow>;
          create: { projectId: string; tagId: string; currentRank?: number };
        }) => {
          writes.push({ operation: 'projectTag.upsert', transaction });
          const key = where.projectId_tagId;
          let row = get().rows.find(
            (item) =>
              item.projectId === key.projectId && item.tagId === key.tagId,
          );
          if (row) Object.assign(row, update);
          else {
            const tag = Object.values(get().tags).find(
              (item) => item.id === create.tagId,
            );
            if (!tag) throw new Error('Unknown fixture tag');
            row = {
              ...create,
              name: tag.name,
              currentRank: create.currentRank ?? -1,
              isActive: true,
              onChart: false,
            };
            get().rows.push(row);
          }
          return Promise.resolve(row);
        },
      ),
      deleteMany: jest.fn(() => {
        throw new Error('Selection replacement must not delete project tags');
      }),
    },
    tagPositionHistory: {
      create: jest.fn(
        ({
          data,
        }: {
          data: { projectId: string; tagId: string; rank: number };
        }) => {
          writes.push({ operation: 'history.create', transaction });
          if (failHistory) throw new Error('Fixture transaction failure');
          const row = { ...data, createdAt: new Date() };
          get().history.push(row);
          return Promise.resolve(row);
        },
      ),
      deleteMany: jest.fn(() => {
        throw new Error('Selection replacement must preserve old history');
      }),
    },
    productEvent: {
      createMany: jest.fn(({ data }: { data: State['events'] }) => {
        for (const event of data) {
          if (!get().events.some((old) => old.dedupeKey === event.dedupeKey))
            get().events.push(event);
        }
        return Promise.resolve({ count: data.length });
      }),
    },
  });
  const prisma = {
    ...ports(() => state, false),
    $transaction: jest.fn(
      async <T>(callback: (tx: ReturnType<typeof ports>) => Promise<T>) => {
        const staged = structuredClone(state);
        const result = await callback(ports(() => staged, true));
        state = staged;
        return result;
      },
    ),
  };
  const jobs: Array<{
    id: string;
    name: string;
    data: Record<string, unknown>;
    timestamp: number;
  }> = [];
  const queue = {
    add: jest.fn(
      (
        name: string,
        data: Record<string, unknown>,
        options?: { timestamp?: number; jobId?: string },
      ) => {
        const job = {
          id: options?.jobId ?? `fixture-job-${jobs.length}`,
          name,
          data,
          timestamp: options?.timestamp ?? Date.now(),
        };
        jobs.push(job);
        return Promise.resolve(job);
      },
    ),
  };
  const events = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new ScraperService(
    prisma as unknown as PrismaService,
    {} as ConfigService,
    queue as unknown as Queue,
    events as unknown as EventsService,
  );
  const processor = new ScraperProcessor(service);
  const page = {
    goto: jest.fn().mockResolvedValue({ ok: () => true, status: () => 200 }),
    cookies: jest
      .fn()
      .mockResolvedValue([{ name: 'bcp', value: 'fixture-only' }]),
    evaluate: jest.fn(() => {
      throw new Error('Workflow test must not execute a network callback');
    }),
  };
  const browser = { close: jest.fn().mockResolvedValue(undefined) };
  const initBrowser = jest
    .spyOn(
      service as unknown as { initBrowser(): Promise<unknown> },
      'initBrowser',
    )
    .mockResolvedValue({ page, browser });
  const metadata = jest
    .spyOn(
      service as unknown as { fetchProjectStats(): Promise<unknown> },
      'fetchProjectStats',
    )
    .mockResolvedValue({
      id: BEHANCE,
      name: 'Verified public fixture',
      tags: NATIVE_TAGS.map((title) => ({ title })),
      stats: {},
    });
  const search = jest
    .spyOn(
      service as unknown as {
        searchProjectIds(
          page: unknown,
          tag: string,
          token: string,
        ): Promise<string[]>;
      },
      'searchProjectIds',
    )
    .mockImplementation(() => {
      // Even the last successful response must not expose half-applied flags.
      expect(
        state.rows
          .filter((row) => row.projectId === PROJECT && row.isActive)
          .map((row) => row.name),
      ).toEqual(OLD_TAGS);
      expect(state.balance).toBe(100);
      expect(state.history).toHaveLength(516);
      return Promise.resolve([BEHANCE]);
    });
  return {
    service,
    prisma,
    processor,
    jobs,
    initial,
    writes,
    browser,
    initBrowser,
    metadata,
    search,
    events,
    snapshot: () => structuredClone(state),
    failHistory: () => {
      failHistory = true;
    },
    completeAfterNextQueueRead: () => {
      completeOnQueueRead = true;
    },
    runJob: async (index: number) => {
      const operation = processor.process(
        jobs[index] as unknown as Job<ScraperJobData, unknown, string>,
      );
      const handled = operation.then(() => undefined);
      await jest.runAllTimersAsync();
      await handled;
    },
  };
}

describe('Atomic native selection through internal import and analysis jobs', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest
      .spyOn(global, 'fetch')
      .mockRejectedValue(new Error('No live network in workflow tests'));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  async function queueReplacement(
    harness: ReturnType<typeof selectionWorkflow>,
  ) {
    await harness.service.queueImportCase(PUBLIC_URL, OWNER, undefined, {
      replaceNativeSelectionOnSuccess: true,
      expectedNativeTags: NATIVE_TAGS,
    });
    expect(harness.jobs).toHaveLength(1);
    expect(harness.jobs[0].data).toMatchObject({
      replaceNativeSelectionOnSuccess: true,
      expectedNativeTags: NATIVE_TAGS,
    });
  }

  function unchangedMeasurements(
    harness: ReturnType<typeof selectionWorkflow>,
  ) {
    const state = harness.snapshot();
    expect(state.rows).toEqual(harness.initial.rows);
    expect(state.history).toEqual(harness.initial.history);
    expect(state.balance).toBe(100);
    expect(state.project.lastAnalyzedAt).toEqual(PREVIOUS);
    expect(
      state.events.filter((event) => event.name === 'SCAN_COMPLETED'),
    ).toHaveLength(0);
  }

  it('keeps old flags through import, then atomically measures 10 native tags rather than a 17-tag union', async () => {
    const harness = selectionWorkflow();
    await queueReplacement(harness);
    await harness.runJob(0);
    unchangedMeasurements(harness);
    expect(harness.jobs).toHaveLength(2);
    expect(harness.jobs[1].data).toMatchObject({
      nativeSelection: {
        replaceNativeSelectionOnSuccess: true,
        nativeTags: NATIVE_TAGS,
      },
    });
    expect(
      harness.writes.some((write) => write.operation.startsWith('projectTag.')),
    ).toBe(false);

    await harness.runJob(1);
    const final = harness.snapshot();
    expect(harness.search.mock.calls.map((call) => call[1])).toEqual(
      NATIVE_TAGS,
    );
    expect(
      final.rows
        .filter((row) => row.projectId === PROJECT && row.isActive)
        .map((row) => row.name),
    ).toEqual(NATIVE_TAGS);
    expect(
      final.rows
        .filter((row) => row.projectId === PROJECT && row.isActive)
        .every((row) => row.onChart && row.currentRank === 1),
    ).toBe(true);
    expect(final.rows.filter((row) => row.projectId === PROJECT)).toHaveLength(
      17,
    );
    expect(final.rows.filter((row) => row.projectId === OTHER_PROJECT)).toEqual(
      harness.initial.rows.filter((row) => row.projectId === OTHER_PROJECT),
    );
    expect(
      final.rows
        .filter(
          (row) => row.projectId === PROJECT && !NATIVE_TAGS.includes(row.name),
        )
        .every((row) => !row.isActive && !row.onChart),
    ).toBe(true);
    expect(final.history.slice(0, 516)).toEqual(harness.initial.history);
    expect(final.history).toHaveLength(526);
    expect(final.balance).toBe(90);
    expect(final.project.analysisStatus).toBe('IDLE');
    expect(
      final.events.filter((event) => event.name === 'SCAN_COMPLETED'),
    ).toHaveLength(1);
    expect(
      harness.writes.filter(
        (write) => write.operation === 'projectTag.deactivate',
      ),
    ).toEqual([{ operation: 'projectTag.deactivate', transaction: true }]);
    expect(
      harness.writes
        .filter((write) =>
          ['user.charge', 'history.create', 'projectTag.upsert'].includes(
            write.operation,
          ),
        )
        .every((write) => write.transaction),
    ).toBe(true);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('preserves the reviewed expected query order after confirming the fresh native composition', async () => {
    const harness = selectionWorkflow();
    harness.metadata.mockResolvedValue({
      id: BEHANCE,
      name: 'Verified public fixture with a different tag order',
      tags: [...NATIVE_TAGS].reverse().map((title) => ({ title })),
      stats: {},
    });
    await queueReplacement(harness);
    await harness.runJob(0);
    unchangedMeasurements(harness);
    expect(harness.jobs[1].data).toMatchObject({
      nativeSelection: {
        replaceNativeSelectionOnSuccess: true,
        nativeTags: NATIVE_TAGS,
      },
    });
    await harness.runJob(1);
    expect(harness.search.mock.calls.map((call) => call[1])).toEqual(
      NATIVE_TAGS,
    );
    expect(harness.snapshot().balance).toBe(90);
    expect(harness.snapshot().history).toHaveLength(526);
  });

  it('does not replace any flags or charge when metadata fails', async () => {
    const harness = selectionWorkflow();
    harness.metadata.mockRejectedValue(
      new BehanceProviderError('metadata', 403, 'HTTP_DENIED'),
    );
    await queueReplacement(harness);
    await harness.runJob(0);
    unchangedMeasurements(harness);
    expect(harness.jobs).toHaveLength(1);
    expect(harness.search).not.toHaveBeenCalled();
    expect(harness.initBrowser).toHaveBeenCalledTimes(1);
    expect(harness.browser.close).toHaveBeenCalledTimes(1);
    expect(harness.snapshot().project.analysisStatus).toBe('FAILED');
  });

  it('rejects a changed native composition between import and analysis before any search', async () => {
    const harness = selectionWorkflow();
    await queueReplacement(harness);
    await harness.runJob(0);
    harness.metadata.mockResolvedValue({
      id: BEHANCE,
      name: 'Verified but changed public fixture',
      tags: [...NATIVE_TAGS.slice(0, 9), 'changed tag'].map((title) => ({
        title,
      })),
      stats: {},
    });
    await harness.runJob(1);
    unchangedMeasurements(harness);
    expect(harness.search).not.toHaveBeenCalled();
    expect(harness.snapshot().project.analysisStatus).toBe('FAILED');
    expect(
      harness.writes.some((write) => write.operation.startsWith('projectTag.')),
    ).toBe(false);
  });

  it('does not allow custom tags to acquire native-selection privileges', async () => {
    const harness = selectionWorkflow();
    await expect(
      harness.service.queueImportCase(PUBLIC_URL, OWNER, ['custom tag'], {
        replaceNativeSelectionOnSuccess: true,
        expectedNativeTags: NATIVE_TAGS,
      }),
    ).rejects.toThrow();
    await expect(
      harness.service.queueProjectAnalysis(
        PROJECT,
        OWNER,
        ['custom tag'],
        {
          replaceNativeSelectionOnSuccess: true,
          nativeTags: NATIVE_TAGS,
        },
        NOW.getTime(),
      ),
    ).rejects.toThrow();
    expect(harness.jobs).toHaveLength(0);
    expect(harness.prisma.$transaction).not.toHaveBeenCalled();
    expect(harness.writes).toEqual([]);
    unchangedMeasurements(harness);
  });

  it('discards an already partly fetched baseline after the fourth search is denied', async () => {
    const harness = selectionWorkflow();
    await queueReplacement(harness);
    await harness.runJob(0);
    harness.search.mockImplementation((_page, tag) => {
      if (tag === NATIVE_TAGS[3])
        throw new BehanceProviderError('search', 403, 'HTTP_DENIED');
      return Promise.resolve([BEHANCE]);
    });
    await harness.runJob(1);
    unchangedMeasurements(harness);
    expect(harness.search).toHaveBeenCalledTimes(4);
    expect(
      harness.writes.some(
        (write) => write.operation === 'projectTag.deactivate',
      ),
    ).toBe(false);
    expect(harness.snapshot().project.analysisStatus).toBe('FAILED');
    expect(harness.snapshot().project.analysisError).toContain(
      'Проверки не списаны',
    );
  });

  it('rolls back selection, credit and ranks if the success transaction fails midway', async () => {
    const harness = selectionWorkflow();
    await queueReplacement(harness);
    await harness.runJob(0);
    harness.failHistory();
    await harness.runJob(1);
    unchangedMeasurements(harness);
    expect(
      harness.writes.filter(
        (write) => write.operation === 'projectTag.deactivate',
      ),
    ).toHaveLength(3);
    expect(harness.snapshot().project.analysisStatus).toBe('FAILED');
  });

  it('does not charge or append history again on a completed-job replay, including a stale pre-read', async () => {
    const harness = selectionWorkflow();
    await queueReplacement(harness);
    await harness.runJob(0);
    const staleProject = await harness.prisma.project.findUnique();
    await harness.runJob(1);
    const completed = harness.snapshot();
    const searches = harness.search.mock.calls.length;
    await harness.runJob(1);
    expect(harness.search).toHaveBeenCalledTimes(searches);
    expect(harness.snapshot()).toEqual(completed);
    harness.prisma.project.findUnique.mockResolvedValueOnce(staleProject);
    harness.search.mockResolvedValue([BEHANCE]);
    await harness.runJob(1);
    expect(harness.snapshot()).toEqual(completed);
    expect(
      harness.writes.filter((write) => write.operation === 'user.charge'),
    ).toHaveLength(1);
    expect(
      harness.writes.filter(
        (write) => write.operation === 'projectTag.deactivate',
      ),
    ).toHaveLength(1);
  });

  it('does not charge a second baseline after a delayed replay of its original import job', async () => {
    const harness = selectionWorkflow();
    await queueReplacement(harness);
    await harness.runJob(0);
    await harness.runJob(1);
    const completed = harness.snapshot();
    await jest.advanceTimersByTimeAsync(1000);
    harness.search.mockResolvedValue([BEHANCE]);
    await harness.runJob(0);
    for (let index = 2; index < harness.jobs.length; index++) {
      await harness.runJob(index);
    }
    expect(harness.snapshot().balance).toBe(completed.balance);
    expect(harness.snapshot().history).toEqual(completed.history);
    expect(harness.snapshot().rows).toEqual(completed.rows);
    expect(
      harness.writes.filter((write) => write.operation === 'user.charge'),
    ).toHaveLength(1);
    expect(
      harness
        .snapshot()
        .events.filter((event) => event.name === 'SCAN_COMPLETED'),
    ).toHaveLength(1);
  });

  it('does not restore PENDING or queue a new native job if completion wins after a stale queue read', async () => {
    const harness = selectionWorkflow();
    harness.completeAfterNextQueueRead();
    await harness.service.queueProjectAnalysis(
      PROJECT,
      OWNER,
      undefined,
      {
        replaceNativeSelectionOnSuccess: true,
        nativeTags: NATIVE_TAGS,
      },
      NOW.getTime(),
    );
    expect(harness.jobs).toHaveLength(0);
    expect(harness.snapshot().project.analysisStatus).toBe('IDLE');
    expect(harness.snapshot().project.lastAnalyzedAt).toEqual(NOW);
    expect(harness.snapshot().rows).toEqual(harness.initial.rows);
    expect(harness.snapshot().history).toHaveLength(516);
    expect(harness.snapshot().balance).toBe(100);
    expect(
      harness.writes.filter(
        (write) => write.operation === 'project.updateMany',
      ),
    ).toHaveLength(0);
  });

  it('preserves ordinary re-import selection semantics when the internal opt-in is absent', async () => {
    const harness = selectionWorkflow();
    await harness.service.queueImportCase(PUBLIC_URL, OWNER);
    expect(harness.jobs[0].data).not.toHaveProperty(
      'replaceNativeSelectionOnSuccess',
    );
    await harness.runJob(0);
    expect(harness.snapshot().rows).toEqual(harness.initial.rows);
    expect(harness.jobs[1].data).not.toHaveProperty('nativeSelection');
    await harness.runJob(1);
    expect(harness.search.mock.calls.map((call) => call[1])).toEqual(OLD_TAGS);
    expect(
      harness
        .snapshot()
        .rows.filter((row) => row.projectId === PROJECT && row.isActive)
        .map((row) => row.name),
    ).toEqual(OLD_TAGS);
    expect(
      harness.writes.some(
        (write) => write.operation === 'projectTag.deactivate',
      ),
    ).toBe(false);
  });
});
