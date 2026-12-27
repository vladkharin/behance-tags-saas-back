import { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import type { Page } from 'puppeteer';
import type { PrismaService } from '../prisma/prisma.service';
import { ScraperService } from './scraper.service';
import { pauseMs, retryAfterMs, scannerPause } from './behance-pause';
import { requestBehanceGraphql } from './behance-response';

function fixture() {
  const runCommand = jest
    .fn<Promise<number>, [string, string[]]>()
    .mockResolvedValue(120000);
  const queue = {
    keys: { limiter: 'limiter' },
    getBackend: () => ({ client: { defineCommand: jest.fn(), runCommand } }),
  } as unknown as Queue;
  const service = new ScraperService(
    {} as PrismaService,
    new ConfigService(),
    queue,
  );
  return { queue, runCommand, service };
}
describe('Behance request pacing', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });
  it('distinguishes gallery denial, missing retry time and throttling', () => {
    expect(pauseMs('metadata', 403, null)).toBe(0);
    expect(pauseMs('metadata', 403, 120000)).toBe(120000);
    expect(pauseMs('session', 403, null)).toBe(60000);
    expect(pauseMs('search', 403, 1000)).toBe(60000);
    expect(pauseMs('metadata', 429, 1000)).toBe(300000);
    expect(pauseMs('search', 429, 3600000)).toBe(3600000);
    expect(pauseMs('session', 401, 120000)).toBe(0);
  });
  it.each([
    '-3',
    '1.2',
    'Wed, 01 Jan 2020 00:00:00 GMT',
    'private',
    '9'.repeat(65),
    '0',
    '99999999999999999',
    undefined,
  ])('ignores malformed or elapsed hints %#', (value) => {
    expect(retryAfterMs(value, Date.UTC(2026, 0, 1))).toBeNull();
  });
  it.each(['120', 'Thu, 01 Jan 2026 00:02:00 GMT'])(
    'normalizes %s on both transports',
    async (hint) => {
      jest.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
      expect(retryAfterMs(hint)).toBe(120000);
      jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response('secret', {
          status: 403,
          headers: { 'retry-after': hint },
        }),
      );
      expect(
        await requestBehanceGraphql({
          query: 'x',
          variables: {},
          token: 'secret',
        }),
      ).toEqual({ status: 403, failure: 'HTTP_ERROR', retryAfterMs: 120000 });
    },
  );
  it('extends the limiter on session denial and keeps the denial terminal if Redis fails', async () => {
    const { service, runCommand } = fixture();
    runCommand.mockRejectedValueOnce(new Error('secret'));
    const page = {
      goto: jest.fn().mockResolvedValue({
        ok: () => false,
        status: () => 403,
        headers: () => ({ 'retry-after': '120' }),
      }),
    } as unknown as Page;
    await expect(service['openSearchPage'](page)).rejects.toMatchObject({
      status: 403,
      terminal: true,
    });
    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(runCommand.mock.calls[0][1]).toContain('120000');
  });
  it('spaces searches and suspends the queue on a GraphQL denial', async () => {
    jest.useFakeTimers();
    const { service, runCommand } = fixture();
    const evaluate = jest
      .fn()
      .mockResolvedValueOnce({
        status: 200,
        payload: { data: { search: { nodes: [] } } },
      })
      .mockResolvedValueOnce({ status: 429, retryAfterMs: 350000 });
    const page = { evaluate } as unknown as Page;
    await service['searchProjectIds'](page, 'a', '');
    const pending = expect(
      service['searchProjectIds'](page, 'b', ''),
    ).rejects.toMatchObject({ terminal: true, status: 429 });
    await jest.advanceTimersByTimeAsync(1499);
    expect(evaluate).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await pending;
    expect(runCommand.mock.calls[0][1]).toContain('350000');
  });
  it('rejects invalid reservation identifiers', async () => {
    const { queue, runCommand } = fixture();
    await expect(scannerPause(queue, 60000, 'finish', '0')).rejects.toThrow();
    expect(runCommand).not.toHaveBeenCalled();
  });
});
