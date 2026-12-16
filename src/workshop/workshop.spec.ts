import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { parseVersion } from './input';
import { WorkshopService } from './workshop.service';
import type { PrismaService } from '../prisma/prisma.service';
import { activeUntil } from '../billings/workshop';
import { Prisma } from '@prisma/client';

const valid = {
  requestId: randomUUID(),
  caseName: 'Лукбук',
  tool: 'competitor',
  content: 'Первая строка\nSecond line 🙂',
};
describe('Private version contract', () => {
  it.each(['title', 'description', 'cover', 'audit', 'competitor'])(
    'accepts text for %s',
    (tool) => {
      expect(parseVersion({ ...valid, tool })).toEqual({ ...valid, tool });
    },
  );
  it('counts Unicode code points and preserves whitespace in nonempty text', () => {
    const sample = {
      ...valid,
      caseName: '🙂'.repeat(80),
      content: '🙂'.repeat(12000),
    };
    expect(parseVersion(sample)).toEqual(sample);
    expect(parseVersion({ ...valid, content: '  1 \n  ' }).content).toBe(
      '  1 \n  ',
    );
  });
  it.each([
    null,
    [],
    {},
    { ...valid, owner: 'x' },
    { ...valid, userId: 'x' },
    { ...valid, activeUntil: '2050' },
    { ...valid, content: {} },
    { ...valid, content: 1 },
    { ...valid, content: '   ' },
    { ...valid, content: 'text\0' },
    { ...valid, content: '\uD800' },
    { ...valid, content: '\uDC00' },
    { ...valid, content: '🚀'.repeat(12001) },
    { ...valid, caseName: ' ' },
    { ...valid, caseName: 'x\nz' },
    { ...valid, caseName: 'x'.repeat(81) },
    { ...valid, tool: 'competitors' },
    { ...valid, tool: '__proto__' },
    { ...valid, requestId: 'not-a-uuid' },
    { ...valid, requestId: 1 },
  ])('refuses malformed request %#', (data) => {
    expect(() => parseVersion(data)).toThrow(BadRequestException);
  });
  it('does not expose database exception text', async () => {
    const db = {
      $transaction: () => {
        throw new Error(valid.content);
      },
    } as unknown as PrismaService;
    const service = new WorkshopService(db);
    await expect(service.save('owner', valid)).rejects.toThrow(
      ServiceUnavailableException,
    );
    await expect(service.save('owner', valid)).rejects.not.toThrow(
      valid.content,
    );
  });
  it('shows only uninterrupted access, not an isolated future term', async () => {
    const tx = {
      workshopPass: {
        findMany: jest.fn().mockResolvedValue([
          { startsAt: new Date(1), endsAt: new Date(1000) },
          { startsAt: new Date(1000), endsAt: new Date(2000) },
          { startsAt: new Date(3000), endsAt: new Date(4000) },
        ]),
      },
    } as unknown as Prisma.TransactionClient;
    expect(await activeUntil(tx, 'owner', new Date(5))).toEqual(new Date(2000));
    expect(await activeUntil(tx, 'owner', new Date(0))).toBeNull();
  });
});

describe('Owner-scoped Workshop history', () => {
  const owner = randomUUID();
  const id = randomUUID();
  const version = {
    id,
    caseName: valid.caseName,
    tool: valid.tool,
    content: valid.content,
    createdAt: new Date(1),
  };
  function setup() {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValue([{ id: owner, time: new Date(10) }]),
      workshopPass: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { startsAt: new Date(1), endsAt: new Date(100) },
          ]),
      },
      workshopRequest: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
      workshopVersion: {
        findMany: jest.fn().mockResolvedValue([version]),
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockResolvedValue(version),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const db = { $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) };
    return { tx, service: new WorkshopService(db as unknown as PrismaService) };
  }
  it('only stores content after a confirmed purchase, in the authenticated account', async () => {
    const { service, tx } = setup();
    await expect(service.save(owner, valid)).resolves.toEqual(version);
    expect(tx.workshopPass.findMany.mock.calls[0]).toMatchObject([
      {
        where: {
          revokedAt: null,
          payment: {
            userId: owner,
            status: 'SUCCESS',
            workshopRefund: null,
          },
        },
      },
    ]);
    expect(tx.workshopVersion.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: { ...valid, userId: owner } }),
    );
  });
  it('retains read/delete access after expiry but rejects creating even one new version', async () => {
    const { service, tx } = setup();
    tx.workshopPass.findMany.mockResolvedValue([]);
    await expect(service.list(owner)).resolves.toEqual({
      activeUntil: null,
      versions: [version],
    });
    expect(tx.workshopVersion.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: owner } }),
    );
    await expect(service.save(owner, valid)).rejects.toMatchObject({
      status: 403,
    });
    expect(tx.workshopVersion.create).not.toHaveBeenCalled();
    await expect(service.remove(owner, id)).resolves.toEqual({ success: true });
    expect(tx.workshopVersion.deleteMany).toHaveBeenCalledWith({
      where: { id, userId: owner },
    });
    tx.workshopVersion.deleteMany.mockResolvedValue({ count: 0 });
    await expect(service.remove(randomUUID(), id)).rejects.toMatchObject({
      status: 404,
    });
  });
  it('caps the entire account at 100 and deduplicates until deletion without restoring deleted content', async () => {
    const { service, tx } = setup();
    tx.workshopVersion.count.mockResolvedValue(100);
    await expect(service.save(owner, valid)).rejects.toMatchObject({
      status: 409,
    });
    tx.workshopRequest.findUnique.mockResolvedValue({ version });
    await expect(service.save(owner, valid)).resolves.toEqual(version);
    await expect(
      service.save(owner, { ...valid, content: 'replacement' }),
    ).rejects.toMatchObject({ status: 409 });
    tx.workshopRequest.findUnique.mockResolvedValue({ version: null });
    await expect(service.save(owner, valid)).rejects.toMatchObject({
      status: 409,
    });
    expect(tx.workshopVersion.create).not.toHaveBeenCalled();
    expect(tx.workshopRequest.create).not.toHaveBeenCalled();
  });
});
