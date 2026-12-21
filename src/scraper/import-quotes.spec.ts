import { ImportQuotes } from './import-quotes';
import { validate } from 'class-validator';
import { ConfirmImportDto } from './dto/scraper.dto';
import type { Queue } from 'bullmq';
import type { PrismaService } from '../prisma/prisma.service';
import { ScraperProcessor } from './scraper.processor';
import type { ScraperService } from './scraper.service';
const url = 'https://www.behance.net/gallery/123/test';
const owner = 'first';
function fixture() {
  const cache = new Map<string, string>();
  const add = jest.fn();
  const queue = {
    add,
    client: {
      set: (k: string, v: string) => cache.set(k, v),
      get: (k: string) => cache.get(k),
      del: (k: string) => Number(cache.delete(k)),
    },
  };
  const user = { plan: 'PRO_STREAM', tagBalance: 3 };
  const tables = {
    user: { findUnique: () => user },
    project: {
      findUnique: jest.fn().mockResolvedValue(null),
      count: () => 0,
      create: jest
        .fn()
        .mockResolvedValue({ id: 'new', lastAnalysisAttemptAt: new Date() }),
      updateMany: jest.fn(),
    },
    productEvent: { createMany: jest.fn() },
    $queryRaw: jest.fn(),
  };
  const db = {
    ...tables,
    $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn(tables)),
  };
  const quotes = new ImportQuotes(
    db as unknown as PrismaService,
    queue as unknown as Queue,
  );
  const start = async () => {
    const { id } = await quotes.start(owner, url, ['#BRAND', 'coffee']);
    await quotes.prepare(owner, id, () =>
      Promise.resolve({
        name: 'case',
        tags: [{ title: 'brand' }, { title: 'UI design' }],
      }),
    );
    return id;
  };
  return { quotes, start, db, add, user };
}
describe('Exact import authorization', () => {
  afterEach(() => jest.useRealTimers());
  it('does not accept an unconfirmed URL or a fractional cost', async () => {
    expect(
      await validate(Object.assign(new ConfirmImportDto(), { url })),
    ).toHaveLength(2);
    expect(
      await validate(
        Object.assign(new ConfirmImportDto(), {
          id: '10000000-1000-4000-8000-000000000001',
          cost: 1.5,
        }),
      ),
    ).toHaveLength(1);
  });
  it('only enqueues one paid job for the exact amount, owner and normalized list', async () => {
    const { quotes, start, db, add } = fixture();
    const id = await start();
    expect(await quotes.status(owner, id)).toMatchObject({
      state: 'ready',
      phrases: ['brand', 'ui design', 'coffee'],
      cost: 3,
      balance: 3,
    });
    await expect(quotes.status('other', id)).rejects.toThrow();
    await expect(quotes.confirm('other', id, 3)).rejects.toThrow();
    await expect(quotes.confirm(owner, id, 1)).rejects.toThrow();
    expect(db.$transaction).not.toHaveBeenCalled();
    const results = await Promise.allSettled([
      quotes.confirm(owner, id, 3),
      quotes.confirm(owner, id, 3),
    ]);
    expect(results.map((x) => x.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(db.project.create).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledTimes(2);
    expect(add).toHaveBeenLastCalledWith(
      'confirmed-import',
      expect.objectContaining({ projectId: 'new' }),
      expect.any(Object),
    );
  });
  it('does not revive an excluded phrase unless added explicitly', async () => {
    const { quotes, start, db } = fixture();
    db.project.findUnique.mockResolvedValue({
      userId: owner,
      id: 'old',
      updatedAt: new Date(),
      tags: [
        { isActive: false, tag: { name: 'ui design' } },
        { isActive: true, tag: { name: 'brand' } },
      ],
    });
    const id = await start();
    expect(await quotes.status(owner, id)).toMatchObject({
      phrases: ['brand', 'coffee'],
      cost: 2,
    });
    db.project.findUnique.mockResolvedValue(null);
    await expect(quotes.confirm(owner, id, 2)).rejects.toThrow();
    expect(db.project.create).not.toHaveBeenCalled();
  });
  it('does not create a project if balance changed or the quote expired', async () => {
    jest.useFakeTimers();
    const { quotes, start, user, db } = fixture();
    const id = await start();
    jest.advanceTimersByTime(600001);
    await expect(quotes.confirm(owner, id, 3)).rejects.toThrow();
    const second = await start();
    user.tagBalance = 2;
    await expect(quotes.confirm(owner, second, 3)).rejects.toThrow(
      /Недостаточно/,
    );
    expect(db.project.create).not.toHaveBeenCalled();
  });
  it('rejects foreign links and does not turn a failed lookup into an empty scan', async () => {
    const { quotes, db } = fixture();
    await expect(
      quotes.start(owner, 'https://example.net/gallery/123'),
    ).rejects.toThrow();
    const { id } = await quotes.start(owner, url);
    expect(await quotes.status(owner, id)).toEqual({ state: 'pending' });
    await quotes.prepare(owner, id, () => Promise.reject(new Error('network')));
    expect(await quotes.status(owner, id)).toMatchObject({ state: 'failed' });
    await expect(quotes.confirm(owner, id, 1)).rejects.toThrow();
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it('never downgrades a malformed confirmed job to a full scan', async () => {
    const analyzeProjectPositions = jest.fn();
    const processor = new ScraperProcessor({
      analyzeProjectPositions,
    } as unknown as ScraperService);
    await expect(
      processor.process({
        name: 'confirmed-import',
        data: { projectId: '1' },
      } as Parameters<ScraperProcessor['process']>[0]),
    ).rejects.toThrow();
    expect(analyzeProjectPositions).not.toHaveBeenCalled();
  });
});
