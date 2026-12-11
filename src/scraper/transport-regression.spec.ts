import puppeteer from 'puppeteer-extra';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { ScraperService } from './scraper.service';

type Browser = Awaited<ReturnType<typeof puppeteer.launch>>;
const page = () => ({
  evaluate: <T>(callback: (...args: string[]) => T, ...args: string[]) =>
    Promise.resolve(callback(...args)),
});
type TestPage = ReturnType<typeof page>;
type ScannerBoundary = {
  initBrowser(): Promise<unknown>;
  closeBrowser(browser: Browser): Promise<void>;
  searchProjectIds(
    page: TestPage,
    tag: string,
    token: string,
  ): Promise<string[]>;
  fetchProjectStats(
    page: TestPage,
    id: string,
    token: string,
  ): Promise<unknown>;
};
const service = () =>
  new ScraperService(
    {} as PrismaService,
    new ConfigService(),
    {} as Queue,
  ) as unknown as ScannerBoundary;
const jsonResponse = (body: unknown, ok = true) =>
  new Response(JSON.stringify(body), { status: ok ? 200 : 503 });

describe('Scanner transport boundaries', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('closes Chromium when a page cannot be created after launch', async () => {
    const browser = {
      newPage: jest.fn().mockRejectedValue(new Error('page failed')),
      close: jest.fn().mockResolvedValue(undefined),
    };
    jest
      .spyOn(puppeteer, 'launch')
      .mockResolvedValue(browser as unknown as Browser);
    await expect(service().initBrowser()).rejects.toThrow('page failed');
    expect(browser.close).toHaveBeenCalledTimes(1);
  });

  it('closes Chromium when request interception setup fails', async () => {
    const page = {
      setDefaultNavigationTimeout: jest.fn(),
      setRequestInterception: jest
        .fn()
        .mockRejectedValue(new Error('setup failed')),
    };
    const browser = {
      newPage: jest.fn().mockResolvedValue(page),
      close: jest.fn().mockResolvedValue(undefined),
    };
    jest
      .spyOn(puppeteer, 'launch')
      .mockResolvedValue(browser as unknown as Browser);
    await expect(service().initBrowser()).rejects.toThrow('setup failed');
    expect(browser.close).toHaveBeenCalledTimes(1);
  });

  it('terminates only its own Chromium process if graceful shutdown hangs', async () => {
    jest.useFakeTimers();
    const kill = jest.fn();
    const browser = {
      close: jest.fn().mockReturnValue(new Promise(() => undefined)),
      process: () => ({ kill }),
    };
    const closing = service().closeBrowser(browser as unknown as Browser);
    await jest.advanceTimersByTimeAsync(5000);
    await closing;
    expect(kill).toHaveBeenCalledWith('SIGKILL');
  });

  it.each([
    { nodes: [{}] },
    { nodes: [null] },
    { nodes: [{ id: 'undefined' }] },
    { nodes: {} },
  ])(
    'rejects malformed search data instead of reporting outside top 100: %j',
    async (search) => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(jsonResponse({ data: { search } }));
      await expect(
        service().searchProjectIds(page(), 'branding', 'test'),
      ).rejects.toThrow('reason=INVALID_SEARCH_RESULTS');
    },
  );

  it('accepts a genuine empty search result and bounds the network request', async () => {
    const fetch = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(jsonResponse({ data: { search: { nodes: [] } } }));
    await expect(
      service().searchProjectIds(page(), 'unique phrase', 'test'),
    ).resolves.toEqual([]);
    expect(fetch.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('never counts results beyond the documented top 100', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(
      jsonResponse({
        data: {
          search: {
            nodes: Array.from({ length: 110 }, (_, i) => ({ id: i + 1 })),
          },
        },
      }),
    );
    expect(
      await service().searchProjectIds(page(), 'branding', 'test'),
    ).toHaveLength(100);
  });

  it.each([
    { ok: false, data: { id: '123', name: 'Public case' } },
    { ok: true, data: { id: '456', name: 'Different project' } },
    { ok: true, data: null },
  ])(
    'does not accept failed or mismatched project metadata: %j',
    async (result) => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(
          jsonResponse({ data: { project: result.data } }, result.ok),
        );
      await expect(
        service().fetchProjectStats(page(), '123', 'test'),
      ).rejects.toThrow(
        result.ok ? 'reason=INVALID_PROJECT_METADATA' : 'HTTP 503',
      );
    },
  );
});
