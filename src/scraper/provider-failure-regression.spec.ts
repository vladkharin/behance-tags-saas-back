import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import type { PrismaService } from '../prisma/prisma.service';
import type { EventsService } from '../events/events.service';
import { ScraperService } from './scraper.service';
import {
  BehanceProviderError,
  httpFailure,
  projectMetadata,
} from './behance-response';

type Workflow = 'import' | 'analysis';
type Stage = 'session' | 'metadata' | 'search';
type Scenario = {
  stage: Stage;
  status?: number;
  network?: boolean;
  payload?: unknown;
};
type ProjectUpdate = {
  where: { id: string };
  data: Record<string, unknown>;
};
const PROJECT_ID = 'fixture-project';
const OWNER_ID = 'fixture-owner';
const BEHANCE_ID = '123456789';
const URL = `https://www.behance.net/gallery/${BEHANCE_ID}/Fixture`;
const PRIVATE_BODY = 'private-provider-body-never-persist';
const PRIVATE_COOKIE = 'private-session-cookie-never-persist';
const happyMetadata = () => ({
  data: {
    project: {
      id: BEHANCE_ID,
      name: 'Public fixture project',
      tags: [{ title: 'ui ux' }],
    },
  },
});
const response = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const forbidden = () =>
  jest
    .fn<Promise<unknown>, unknown[]>()
    .mockRejectedValue(
      new Error('Failure regression must not enter this mutation'),
    );

function setup(scenario: Scenario) {
  const project = {
    id: PROJECT_ID,
    userId: OWNER_ID,
    behanceId: BEHANCE_ID,
    url: URL,
    title: 'Previous fixture title',
    lastAnalyzedAt: new Date('2026-12-01T10:00:00Z'),
    lastAnalysisAttemptAt: new Date('2026-12-11T17:00:00Z'),
    user: { id: OWNER_ID, plan: 'FREE', tagBalance: 20 },
    tags: [
      {
        tagId: 'fixture-native-tag',
        tag: { name: 'ui ux' },
        currentRank: 7,
        isActive: true,
        onChart: true,
      },
    ],
  };
  const originalProject = JSON.stringify(project);
  const prisma = {
    project: {
      findUnique: jest.fn().mockResolvedValue(project),
      update: jest
        .fn<Promise<typeof project>, [ProjectUpdate]>()
        .mockResolvedValue(project),
      updateMany: forbidden(),
    },
    user: { updateMany: forbidden() },
    tag: { createMany: forbidden(), findMany: forbidden() },
    projectTag: {
      upsert: forbidden(),
      update: forbidden(),
      updateMany: forbidden(),
      deleteMany: forbidden(),
    },
    tagPositionHistory: { create: forbidden(), createMany: forbidden() },
    productEvent: { createMany: forbidden() },
    $transaction: forbidden(),
  };
  const queue = { add: forbidden() };
  const events = {
    record: jest.fn<Promise<void>, unknown[]>().mockResolvedValue(undefined),
  };
  const service = new ScraperService(
    prisma as unknown as PrismaService,
    {} as ConfigService,
    queue as unknown as Queue,
    events as unknown as EventsService,
  );
  const queueAnalysis = jest
    .spyOn(service, 'queueProjectAnalysis')
    .mockRejectedValue(new Error('Failure must not queue analysis'));
  const graphqlStages: Stage[] = [];
  jest
    .spyOn(
      service as unknown as { fetchProjectStats(): Promise<unknown> },
      'fetchProjectStats',
    )
    .mockImplementation(() => {
      graphqlStages.push('metadata');
      try {
        if (scenario.stage === 'metadata') {
          if (scenario.network)
            throw new BehanceProviderError('metadata', null, 'NETWORK_ERROR');
          if (scenario.status && scenario.status !== 200)
            throw httpFailure('metadata', scenario.status);
          return Promise.resolve(
            projectMetadata(
              { status: 200, payload: scenario.payload },
              BEHANCE_ID,
            ),
          );
        }
        return Promise.resolve(
          projectMetadata(
            { status: 200, payload: happyMetadata() },
            BEHANCE_ID,
          ),
        );
      } catch (error) {
        return Promise.reject(
          error instanceof Error
            ? error
            : new Error('Invalid public metadata fixture'),
        );
      }
    });
  const fetch = jest
    .spyOn(global, 'fetch')
    .mockImplementation((input, init) => {
      if (
        input !== 'https://www.behance.net/v3/graphql' ||
        typeof init?.body !== 'string'
      ) {
        throw new Error('Unexpected mocked provider request');
      }
      const body = JSON.parse(init.body) as { query: string };
      if (body.query.includes('ProjectPage'))
        throw new Error('Metadata GraphQL is forbidden');
      const stage = 'search';
      graphqlStages.push(stage);
      if (scenario.stage === stage) {
        if (scenario.network)
          return Promise.reject(new TypeError(PRIVATE_BODY));
        if (scenario.status && scenario.status !== 200) {
          return Promise.resolve(
            new Response(`<html>${PRIVATE_BODY}</html>`, {
              status: scenario.status,
              headers: { 'Content-Type': 'text/html' },
            }),
          );
        }
        return Promise.resolve(response(scenario.payload));
      }
      return Promise.resolve(
        response({ data: { search: { nodes: [{ id: BEHANCE_ID }] } } }),
      );
    });
  const instances: Array<{
    browser: { close: jest.Mock<Promise<void>, []> };
    page: {
      goto: jest.Mock;
      cookies: jest.Mock;
      evaluate: jest.Mock;
    };
    sessionId: string;
  }> = [];
  type BrowserSeam = {
    initBrowser(): Promise<(typeof instances)[number]>;
  };
  const initBrowser = jest
    .spyOn(service as unknown as BrowserSeam, 'initBrowser')
    .mockImplementation(() => {
      const instance = {
        browser: {
          close: jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
        },
        page: {
          goto: jest.fn(() => {
            if (scenario.stage === 'session' && scenario.network) {
              return Promise.reject(new TypeError(PRIVATE_BODY));
            }
            const status =
              scenario.stage === 'session' ? (scenario.status ?? 200) : 200;
            return Promise.resolve({
              ok: () => status >= 200 && status < 300,
              status: () => status,
            });
          }),
          cookies: jest
            .fn()
            .mockResolvedValue([{ name: 'bcp', value: PRIVATE_COOKIE }]),
          evaluate: jest.fn(
            (callback: (...args: unknown[]) => unknown, ...args: unknown[]) =>
              Promise.resolve(callback(...args)),
          ),
        },
        sessionId: `fixture-session-${instances.length}`,
      };
      instances.push(instance);
      return Promise.resolve(instance);
    });
  return {
    service,
    prisma,
    queue,
    events,
    fetch,
    graphqlStages,
    initBrowser,
    instances,
    queueAnalysis,
    project,
    originalProject,
  };
}
type Harness = ReturnType<typeof setup>;

async function run(harness: Harness, workflow: Workflow) {
  const operation =
    workflow === 'import'
      ? harness.service.importCaseLogic(PROJECT_ID, URL, OWNER_ID)
      : harness.service.analyzeProjectPositions(PROJECT_ID);
  // Attach rejection handling before advancing fake timers; failure propagation
  // itself is not the contract under test, persisted safety is.
  const settled = operation.then(
    () => undefined,
    () => undefined,
  );
  await jest.runAllTimersAsync();
  await settled;
}
function assertNoResultsOrSelectionWrites(harness: Harness) {
  for (const mutation of [
    harness.prisma.$transaction,
    harness.prisma.project.updateMany,
    harness.prisma.user.updateMany,
    harness.prisma.tag.createMany,
    harness.prisma.tag.findMany,
    ...Object.values(harness.prisma.projectTag),
    ...Object.values(harness.prisma.tagPositionHistory),
    harness.prisma.productEvent.createMany,
    harness.queue.add,
    harness.queueAnalysis,
  ]) {
    expect(mutation).not.toHaveBeenCalled();
  }
  expect(JSON.stringify(harness.project)).toBe(harness.originalProject);
  for (const [update] of harness.prisma.project.update.mock.calls) {
    expect(update.where).toEqual({ id: PROJECT_ID });
    expect(
      Object.keys(update.data).every((key) =>
        ['analysisStatus', 'analysisError'].includes(key),
      ),
    ).toBe(true);
  }
  const last = harness.prisma.project.update.mock.calls.at(-1)?.[0];
  expect(last?.data.analysisStatus).toBe('FAILED');
  expect(typeof last?.data.analysisError).toBe('string');
  const message = String(last?.data.analysisError);
  expect(message).not.toContain(PRIVATE_BODY);
  expect(message).not.toContain(PRIVATE_COOKIE);
  expect(message).not.toMatch(
    /stage=|reason=|HTTP_DENIED|INVALID_GRAPHQL_ERRORS/,
  );
  expect(harness.events.record).toHaveBeenCalledTimes(1);
  expect(harness.events.record.mock.calls[0][0]).toBe('SCAN_FAILED');
  for (const instance of harness.instances) {
    expect(instance.browser.close).toHaveBeenCalledTimes(1);
  }
  return message;
}
const workflows: Workflow[] = ['import', 'analysis'];
const denied = [401, 403, 429];

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-12-11T18:00:00Z'));
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('Provider failures through real scanner workflows without live IO', () => {
  it.each([false, true])(
    'imports valid native metadata while preserving optional stats and inactive selections (views present=%s)',
    async (includeViews) => {
      const metadata = happyMetadata();
      const payload = {
        data: {
          project: {
            ...metadata.data.project,
            ...(includeViews ? { stats: { views: { all: 0 } } } : {}),
          },
        },
      };
      const harness = setup({ stage: 'metadata', status: 200, payload });
      harness.project.tags[0].isActive = false;
      harness.project.tags[0].onChart = false;
      const originalSelection = JSON.stringify(harness.project.tags);
      const inactiveRelation = {
        isActive: false,
        onChart: false,
        currentRank: 7,
      };
      harness.prisma.$transaction.mockImplementation(async (callback) => {
        if (typeof callback !== 'function')
          throw new Error('Expected transaction callback');
        return (callback as (tx: typeof harness.prisma) => Promise<unknown>)(
          harness.prisma,
        );
      });
      harness.prisma.tag.createMany.mockResolvedValue({ count: 0 });
      harness.prisma.tag.findMany.mockResolvedValue([
        { id: 'fixture-native-tag', name: 'ui ux' },
      ]);
      harness.prisma.projectTag.upsert.mockImplementation((argument) => {
        const args = argument as { update: Record<string, unknown> };
        Object.assign(inactiveRelation, args.update);
        return Promise.resolve(inactiveRelation);
      });
      harness.queueAnalysis.mockResolvedValue({
        success: true,
        message: 'Fixture queue accepted',
      });
      await run(harness, 'import');
      expect(harness.initBrowser).toHaveBeenCalledTimes(1);
      expect(harness.instances[0].browser.close).toHaveBeenCalledTimes(1);
      expect(harness.prisma.$transaction).toHaveBeenCalledTimes(1);
      const imported = harness.prisma.project.update.mock.calls
        .map(([args]) => args)
        .find((args) => args.data.behanceId === BEHANCE_ID);
      expect(imported?.data).toMatchObject({
        title: metadata.data.project.name,
        analysisStatus: 'IDLE',
        analysisError: null,
      });
      if (includeViews) expect(imported?.data).toHaveProperty('views', 0);
      else expect(imported?.data).not.toHaveProperty('views');
      expect(imported?.data).not.toHaveProperty('appreciations');
      expect(imported?.data).not.toHaveProperty('comments');
      expect(harness.prisma.projectTag.upsert).toHaveBeenCalledWith({
        where: {
          projectId_tagId: {
            projectId: PROJECT_ID,
            tagId: 'fixture-native-tag',
          },
        },
        update: {},
        create: { projectId: PROJECT_ID, tagId: 'fixture-native-tag' },
      });
      expect(inactiveRelation).toEqual({
        isActive: false,
        onChart: false,
        currentRank: 7,
      });
      expect(JSON.stringify(harness.project.tags)).toBe(originalSelection);
      expect(harness.prisma.projectTag.updateMany).not.toHaveBeenCalled();
      expect(harness.prisma.projectTag.deleteMany).not.toHaveBeenCalled();
      expect(harness.prisma.user.updateMany).not.toHaveBeenCalled();
      expect(harness.prisma.tagPositionHistory.create).not.toHaveBeenCalled();
      expect(harness.events.record).not.toHaveBeenCalled();
      expect(harness.queueAnalysis).toHaveBeenCalledWith(
        PROJECT_ID,
        OWNER_ID,
        undefined,
        undefined,
        undefined,
      );
      expect(harness.queue.add).not.toHaveBeenCalled();
    },
  );

  it('discards an already collected first rank when the next search is denied', async () => {
    const harness = setup({ stage: 'search', status: 403 });
    harness.project.tags.push({
      tagId: 'fixture-second-tag',
      tag: { name: 'figma' },
      currentRank: 30,
      isActive: true,
      onChart: true,
    });
    harness.originalProject = JSON.stringify(harness.project);
    const queries: string[] = [];
    harness.fetch.mockImplementation((_input, init) => {
      if (typeof init?.body !== 'string')
        throw new Error('Expected fixture request body');
      const body = JSON.parse(init.body) as {
        query: string;
        variables: Record<string, string>;
      };
      if (body.query.includes('ProjectPage'))
        return Promise.resolve(response(happyMetadata()));
      queries.push(body.variables.query);
      return Promise.resolve(
        body.variables.query === 'ui ux'
          ? response({ data: { search: { nodes: [{ id: BEHANCE_ID }] } } })
          : new Response(`<html>${PRIVATE_BODY}</html>`, { status: 403 }),
      );
    });
    await run(harness, 'analysis');
    expect(queries).toEqual(['ui ux', 'figma']);
    expect(harness.initBrowser).toHaveBeenCalledTimes(1);
    const message = assertNoResultsOrSelectionWrites(harness);
    expect(message).toContain('Ошибка при проверке позиций');
    expect(message).toContain('HTTP 403');
  });

  it.each(denied.map((status) => ({ workflow: 'analysis' as const, status })))(
    '$workflow stops after one navigation HTTP $status',
    async ({ workflow, status }) => {
      const harness = setup({ stage: 'session', status });
      await run(harness, workflow);
      expect(harness.initBrowser).toHaveBeenCalledTimes(1);
      expect(harness.fetch).not.toHaveBeenCalled();
      const message = assertNoResultsOrSelectionWrites(harness);
      expect(message).toContain('Ошибка при открытии поиска');
      expect(message).toContain(`HTTP ${status}`);
      expect(message).toContain('Проверки не списаны');
    },
  );

  it.each(
    workflows.flatMap((workflow) =>
      denied.map((status) => ({ workflow, status })),
    ),
  )(
    '$workflow stops after one public metadata HTTP $status',
    async ({ workflow, status }) => {
      const harness = setup({ stage: 'metadata', status });
      await run(harness, workflow);
      expect(harness.initBrowser).toHaveBeenCalledTimes(1);
      expect(harness.graphqlStages).toEqual(['metadata']);
      const message = assertNoResultsOrSelectionWrites(harness);
      expect(message).toContain('Ошибка при получении данных проекта');
      expect(message).toContain(`HTTP ${status}`);
      expect(message).toContain('Проверки не списаны');
    },
  );

  it.each(denied)(
    'analysis stops after one search GraphQL HTTP %i',
    async (status) => {
      const harness = setup({ stage: 'search', status });
      await run(harness, 'analysis');
      expect(harness.initBrowser).toHaveBeenCalledTimes(1);
      expect(harness.graphqlStages).toEqual(['metadata', 'search']);
      const message = assertNoResultsOrSelectionWrites(harness);
      expect(message).toContain('Ошибка при проверке позиций');
      expect(message).toContain(`HTTP ${status}`);
      expect(message).toContain('Проверки не списаны');
    },
  );

  it.each([
    {
      label: 'mismatched project',
      payload: {
        data: { project: { ...happyMetadata().data.project, id: '987654321' } },
      },
    },
    {
      label: 'missing native tags',
      payload: { data: { project: { id: BEHANCE_ID, name: 'Fixture' } } },
    },
    {
      label: 'invalid tag title',
      payload: {
        data: {
          project: { ...happyMetadata().data.project, tags: [{ title: null }] },
        },
      },
    },
    {
      label: 'malformed GraphQL errors',
      payload: { errors: {}, ...happyMetadata() },
    },
  ])('does not import selection from $label', async ({ payload }) => {
    const harness = setup({ stage: 'metadata', status: 200, payload });
    await run(harness, 'import');
    expect(harness.initBrowser).toHaveBeenCalledTimes(3);
    assertNoResultsOrSelectionWrites(harness);
  });

  it('does not turn errors:{} with an empty search list into an outside-top-100 measurement', async () => {
    const harness = setup({
      stage: 'search',
      status: 200,
      payload: { errors: {}, data: { search: { nodes: [] } } },
    });
    await run(harness, 'analysis');
    expect(harness.initBrowser).toHaveBeenCalledTimes(3);
    const message = assertNoResultsOrSelectionWrites(harness);
    expect(message).toContain('Ошибка при проверке позиций');
    expect(message).toContain('Behance не предоставил корректный ответ');
    expect(message).not.toContain('HTTP 200');
  });

  it.each(
    workflows.flatMap((workflow) => [
      ...(workflow === 'analysis'
        ? [
            { workflow, stage: 'session' as Stage, network: true },
            { workflow, stage: 'session' as Stage, status: 503 },
          ]
        : []),
      { workflow, stage: 'metadata' as Stage, network: true },
      { workflow, stage: 'metadata' as Stage, status: 503 },
    ]),
  )(
    '$workflow bounds transient $stage failure to three attempts: $network / $status',
    async (scenario) => {
      const harness = setup(scenario);
      await run(harness, scenario.workflow);
      expect(harness.initBrowser).toHaveBeenCalledTimes(3);
      assertNoResultsOrSelectionWrites(harness);
    },
  );

  it.each([
    { stage: 'search' as Stage, network: true },
    { stage: 'search' as Stage, status: 503 },
  ])(
    'bounds transient analysis search failure to three attempts: %p',
    async (scenario) => {
      const harness = setup(scenario);
      await run(harness, 'analysis');
      expect(harness.initBrowser).toHaveBeenCalledTimes(3);
      expect(harness.graphqlStages).toEqual([
        'metadata',
        'search',
        'metadata',
        'search',
        'metadata',
        'search',
      ]);
      assertNoResultsOrSelectionWrites(harness);
    },
  );
});
