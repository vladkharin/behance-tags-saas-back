import { ConfigService } from '@nestjs/config';
import { ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EventsService } from './events.service';
type Insert = { data: Record<string, unknown>[]; skipDuplicates: boolean };
const visitorId = '11111111-1111-4111-8111-111111111111';
const user = {
  id: 'account',
  email: 'person@example.test',
  createdAt: new Date('2026-12-08T10:00:00Z'),
};
describe('Acquisition persistence boundaries', () => {
  function setup() {
    const productEvent = {
      findFirst: jest
        .fn<Promise<Record<string, unknown> | null>, [unknown]>()
        .mockResolvedValue(null),
      createMany: jest
        .fn<Promise<{ count: number }>, [Insert]>()
        .mockResolvedValue({ count: 1 }),
      updateMany: jest
        .fn<Promise<{ count: number }>, [unknown]>()
        .mockResolvedValue({ count: 1 }),
    };
    const tx = { productEvent, $executeRaw: jest.fn().mockResolvedValue(1) };
    const transaction = jest.fn(
      (callback: (value: typeof tx) => Promise<void>) => callback(tx),
    );
    const service = new EventsService(
      { productEvent, $transaction: transaction } as unknown as PrismaService,
      new ConfigService({ ANALYTICS_EXCLUDED_EMAILS: 'qa@example.test' }),
    );
    return { service, productEvent, transaction, tx };
  }
  it('keeps the first observed generator visit through a later registration', async () => {
    const { service, productEvent } = setup();
    const path = '/behance-tag-generator';
    await service.visit(visitorId, path, 'google', path, false, 'browser');
    const visit = productEvent.createMany.mock.calls[0][0].data[0];
    expect(visit).toMatchObject({
      name: 'PAGE_VISIT',
      visitorId,
      entityId: path,
      trafficClass: 'browser',
      landingPath: path,
      attributionKind: 'observed-visit',
    });
    productEvent.findFirst.mockImplementation((query) =>
      Promise.resolve(
        (query as { where: { name?: string } }).where.name === 'PAGE_VISIT'
          ? {
              ...visit,
              id: 'page',
              createdAt: new Date(+user.createdAt - 1000),
            }
          : null,
      ),
    );
    await service.registered(user, {
      visitorId,
      acquisitionSource: 'direct',
      acquisitionLandingPath: '/auth',
    });
    expect(productEvent.createMany.mock.calls[1][0].data[0]).toMatchObject({
      name: 'REGISTERED',
      visitorId,
      source: 'google',
      landingPath: path,
      attributionKind: 'observed-visit',
    });
  });
  it('keeps old visit packets legacy and records a separate new browser observation', async () => {
    const { service, productEvent } = setup();
    await service.visit(visitorId, '/', 'direct');
    await service.visit(
      visitorId,
      '/',
      'google',
      '/guides/case',
      false,
      'browser',
    );
    expect(productEvent.createMany.mock.calls[0][0].data[0]).toMatchObject({
      attributionKind: null,
      landingPath: null,
      dedupeKey: `public-v3:unknown:PAGE_VISIT:legacy:${visitorId}:/`,
    });
    expect(productEvent.createMany.mock.calls[1][0].data[0]).toMatchObject({
      attributionKind: 'observed-visit',
      landingPath: '/guides/case',
      dedupeKey: `public-v3:browser:PAGE_VISIT:observed-visit:${visitorId}:/`,
    });
  });
  it('marks existing rows after insert, even when dedupe skipped the marker, and remains sticky', async () => {
    const { service, productEvent } = setup();
    productEvent.createMany.mockResolvedValue({ count: 0 });
    await service.visit(visitorId, '/', 'direct', '/', true);
    expect(productEvent.updateMany).toHaveBeenCalledWith({
      where: { visitorId },
      data: { isInternal: true },
    });
    expect(productEvent.updateMany.mock.invocationCallOrder[0]).toBeGreaterThan(
      productEvent.createMany.mock.invocationCallOrder[0],
    );
    productEvent.findFirst.mockResolvedValue({ id: 'internal-record' });
    await service.visit(visitorId, '/plans', 'direct', '/', false);
    expect(productEvent.createMany.mock.calls[1][0].data[0].isInternal).toBe(
      true,
    );
  });
  it('does not acknowledge an explicit opt-out when persistence failed, while ordinary visits remain best-effort', async () => {
    const { service, productEvent } = setup();
    productEvent.updateMany.mockRejectedValue(new Error('offline'));
    await expect(
      service.visit(visitorId, '/', 'direct', '/', true),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    productEvent.createMany.mockRejectedValue(new Error('offline'));
    await expect(service.visit(visitorId, '/', 'direct', '/')).resolves.toEqual(
      { success: true },
    );
  });
  it('prefers the observed first source over client fallback and excludes configured QA', async () => {
    const { service, productEvent } = setup();
    productEvent.findFirst.mockImplementation((value) =>
      Promise.resolve(
        (value as { where: { name?: string } }).where.name === 'PAGE_VISIT'
          ? {
              id: 'page',
              source: 'google',
              landingPath: '/guides/case',
              createdAt: new Date('2026-12-08T09:00:00Z'),
            }
          : null,
      ),
    );
    await service.registered(
      { ...user, email: 'QA@example.test' },
      {
        visitorId,
        acquisitionSource: 'campaign',
        acquisitionLandingPath: '/plans',
      },
    );
    expect(productEvent.createMany.mock.calls[0][0].data[0]).toMatchObject({
      name: 'REGISTERED',
      source: 'google',
      landingPath: '/guides/case',
      attributionKind: 'observed-visit',
      isInternal: true,
    });
    expect(productEvent.updateMany).toHaveBeenCalledWith({
      where: { visitorId },
      data: { isInternal: true },
    });
  });
  it('records only a client-declared registration when page transport was blocked', async () => {
    const { service, productEvent } = setup();
    await service.registered(user, {
      visitorId,
      acquisitionSource: 'campaign',
      acquisitionLandingPath: '/plans',
    });
    expect(productEvent.createMany.mock.calls[0][0].data[0]).toMatchObject({
      name: 'REGISTERED',
      attributionKind: 'client-declared',
      source: 'campaign',
      landingPath: '/plans',
    });
    expect(productEvent.createMany).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['dsgners', 'google'],
    ['dsgners-case-presentation', 'dsgners-uiux-query-selection'],
    ['dsgners-uiux-query-selection', 'dsgners-case-presentation'],
    ['dsgners-coffee-tags', 'google'],
    ['google', 'dsgners-case-presentation'],
    ['google', 'dsgners-uiux-query-selection'],
    ['google', 'dsgners'],
    ['behance', 'dsgners'],
    ['google', 'behance'],
    ['dprofile', 'google'],
    ['behance', 'dprofile'],
    ['google', 'dprofile'],
  ])(
    'keeps the first observed %s source over a later %s declaration',
    async (firstSource, declaredSource) => {
      const { service, productEvent } = setup();
      await service.visit(visitorId, '/', firstSource, '/', false, 'browser');
      expect(productEvent.createMany.mock.calls[0][0].data[0]).toMatchObject({
        name: 'PAGE_VISIT',
        source: firstSource,
        landingPath: '/',
        attributionKind: 'observed-visit',
      });
      productEvent.createMany.mockClear();
      productEvent.findFirst.mockImplementation((value) =>
        Promise.resolve(
          (value as { where: { name?: string } }).where.name === 'PAGE_VISIT'
            ? {
                id: 'first-page',
                source: firstSource,
                landingPath: '/',
                createdAt: new Date('2026-12-08T09:00:00Z'),
              }
            : null,
        ),
      );
      await service.registered(user, {
        visitorId,
        acquisitionSource: declaredSource,
        acquisitionLandingPath: '/plans',
      });
      expect(productEvent.createMany.mock.calls[0][0].data[0]).toMatchObject({
        name: 'REGISTERED',
        source: firstSource,
        landingPath: '/',
        attributionKind: 'observed-visit',
      });
      const pageQuery = productEvent.findFirst.mock.calls
        .map(
          ([value]) => value as { where: { name?: string }; orderBy?: unknown },
        )
        .find((query) => query.where.name === 'PAGE_VISIT');
      expect(pageQuery?.where).toMatchObject({ trafficClass: 'browser' });
      expect(pageQuery?.orderBy).toEqual([{ createdAt: 'asc' }, { id: 'asc' }]);
    },
  );
  it.each([
    'dsgners',
    'dsgners-case-presentation',
    'dsgners-uiux-query-selection',
    'dsgners-coffee-tags',
    'dprofile',
  ])(
    'retains a %s declaration as fallback without inventing a visit or bypassing QA',
    async (source) => {
      const { service, productEvent } = setup();
      await service.registered(
        { ...user, email: 'qa@example.test' },
        {
          visitorId,
          acquisitionSource: source,
          acquisitionLandingPath: '/',
        },
      );
      expect(productEvent.createMany).toHaveBeenCalledTimes(1);
      expect(productEvent.createMany.mock.calls[0][0].data[0]).toMatchObject({
        name: 'REGISTERED',
        source,
        landingPath: '/',
        attributionKind: 'client-declared',
        isInternal: true,
      });
      expect(productEvent.updateMany).toHaveBeenCalledWith({
        where: { visitorId },
        data: { isInternal: true },
      });
    },
  );
  it('never overwrites attribution on registration retries and absorbs DB errors', async () => {
    const { service, productEvent, transaction } = setup();
    productEvent.findFirst.mockResolvedValue({
      name: 'REGISTERED',
      source: 'google',
    });
    await service.registered(user, {
      visitorId,
      acquisitionSource: 'campaign',
      acquisitionLandingPath: '/plans',
    });
    expect(productEvent.createMany).not.toHaveBeenCalled();
    transaction.mockRejectedValue(new Error('offline'));
    await expect(service.registered(user, {})).resolves.toBeUndefined();
  });
});
