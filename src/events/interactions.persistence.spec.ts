import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { EventsService } from './events.service';
import { CTA_IDS, GUIDE_PROJECT_SUBMIT_PATHS } from './interactions';
type Insert = { data: Record<string, unknown>[]; skipDuplicates: boolean };
const visitorId = '11111111-1111-4111-8111-111111111111';
function setup() {
  const productEvent = {
    findFirst: jest
      .fn<Promise<{ id: string } | null>, [unknown]>()
      .mockResolvedValue(null),
    createMany: jest
      .fn<Promise<{ count: number }>, [Insert]>()
      .mockResolvedValue({ count: 1 }),
    updateMany: jest
      .fn<Promise<{ count: number }>, [unknown]>()
      .mockResolvedValue({ count: 1 }),
  };
  const service = new EventsService(
    { productEvent } as unknown as PrismaService,
    new ConfigService(),
  );
  return { service, productEvent };
}
describe('CTA persistence boundary', () => {
  it('limits generator registration to its exact placement while retaining earlier landings', async () => {
    const { service, productEvent } = setup();
    const path = '/behance-tag-generator';
    const cta = 'generator_register';
    await service.cta(visitorId, path, 'google', cta, '/tags');
    expect(productEvent.createMany.mock.calls[0][0]).toMatchObject({
      data: [
        {
          name: 'CTA_CLICK',
          entityId: `${path}#${cta}`,
          landingPath: '/tags',
          dedupeKey: `public-v3:unknown:CTA_CLICK:client-click:${visitorId}:${path}#${cta}`,
        },
      ],
      skipDuplicates: true,
    });
    for (const other of [
      '/',
      '/tags',
      '/guides/case',
      '/demo',
      '/auth',
      path + '?tags=ui',
    ]) {
      await expect(
        service.cta(visitorId, other, 'google', cta),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    for (const other of [
      ...CTA_IDS,
      'generator_copy',
      'generator_register:ui',
    ]) {
      if (other !== cta)
        await expect(
          service.cta(visitorId, path, 'google', other),
        ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(productEvent.createMany).toHaveBeenCalledTimes(1);
  });

  it('records the demo own-project submit as a fixed URL-free placement without widening source categories', async () => {
    const { service, productEvent } = setup();
    await service.cta(
      visitorId,
      '/demo',
      'behance',
      'demo_project_submit',
      '/demo',
    );
    await service.cta(
      visitorId,
      '/demo',
      'campaign',
      'demo_project_submit',
      '/',
    );
    expect(productEvent.createMany.mock.calls[0][0]).toEqual({
      data: [
        {
          name: 'CTA_CLICK',
          visitorId,
          entityId: '/demo#demo_project_submit',
          source: 'behance',
          landingPath: '/demo',
          attributionKind: 'client-click',
          isInternal: false,
          trafficClass: 'unknown',
          dedupeKey: `public-v3:unknown:CTA_CLICK:client-click:${visitorId}:/demo#demo_project_submit`,
        },
      ],
      skipDuplicates: true,
    });
    expect(productEvent.createMany.mock.calls[1][0].data[0].dedupeKey).toBe(
      productEvent.createMany.mock.calls[0][0].data[0].dedupeKey,
    );
    for (const path of [
      '/',
      '/auth',
      '/guides/case',
      '/demo?url=private',
      '/demo#private',
    ])
      await expect(
        service.cta(visitorId, path, 'direct', 'demo_project_submit'),
      ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.cta(visitorId, '/demo', 'demo', 'demo_project_submit'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(productEvent.createMany).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(productEvent.createMany.mock.calls)).not.toContain(
      'behance.net',
    );
  });

  it('deduplicates valid project-submit facts without storing the project URL or replacing the first context', async () => {
    const { service, productEvent } = setup();
    for (const [cta, path] of Object.entries(GUIDE_PROJECT_SUBMIT_PATHS)) {
      await service.cta(visitorId, path, 'google', cta, '/guides/case');
      await service.cta(visitorId, path, 'dsgners', cta, path);
      const calls = productEvent.createMany.mock.calls.slice(-2);
      expect(calls[0][0]).toMatchObject({
        data: [
          {
            entityId: `${path}#${cta}`,
            source: 'google',
            landingPath: '/guides/case',
            attributionKind: 'client-click',
            dedupeKey: `public-v3:unknown:CTA_CLICK:client-click:${visitorId}:${path}#${cta}`,
          },
        ],
        skipDuplicates: true,
      });
      expect(calls[1][0].data[0].dedupeKey).toBe(calls[0][0].data[0].dedupeKey);
      expect(Object.keys(calls[0][0].data[0]).sort()).toEqual(
        [
          'name',
          'visitorId',
          'entityId',
          'source',
          'landingPath',
          'attributionKind',
          'isInternal',
          'trafficClass',
          'dedupeKey',
        ].sort(),
      );
      await expect(
        service.cta(visitorId, '/guides/case', 'google', cta),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(productEvent.createMany).toHaveBeenCalledTimes(4);
    expect(productEvent.updateMany).not.toHaveBeenCalled();
  });
  it('inserts only a versioned CTA with a unique-browser key and no free payload', async () => {
    const { service, productEvent } = setup();
    await service.cta(
      visitorId,
      '/guides/case',
      'google',
      'guide_register',
      '/',
    );
    await service.cta(
      visitorId,
      '/guides/case',
      'campaign',
      'guide_register',
      '/plans',
    );
    const first = productEvent.createMany.mock.calls[0][0];
    expect(first).toEqual({
      data: [
        {
          name: 'CTA_CLICK',
          visitorId,
          entityId: '/guides/case#guide_register',
          source: 'google',
          landingPath: '/',
          attributionKind: 'client-click',
          isInternal: false,
          trafficClass: 'unknown',
          dedupeKey: `public-v3:unknown:CTA_CLICK:client-click:${visitorId}:/guides/case#guide_register`,
        },
      ],
      skipDuplicates: true,
    });
    expect(productEvent.createMany.mock.calls[1][0].data[0].dedupeKey).toBe(
      first.data[0].dedupeKey,
    );
    expect(productEvent.updateMany).not.toHaveBeenCalled();
    expect(productEvent.findFirst.mock.calls).toEqual([
      [{ where: { visitorId, isInternal: true }, select: { id: true } }],
      [{ where: { visitorId, isInternal: true }, select: { id: true } }],
    ]);
  });
  it('fails strict validation before persistence', async () => {
    const { service, productEvent } = setup();
    for (const [path, cta] of [
      ['/demo', 'landing_register'],
      ['/?utm_source=private', 'landing_demo'],
      ['/', 'arbitrary-text'],
    ])
      await expect(
        service.cta(visitorId, path, 'direct', cta, '/'),
      ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.cta(visitorId, '/', 'referrer@example.test', 'landing_demo', '/'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(productEvent.createMany).not.toHaveBeenCalled();
  });
  it('updates only sticky internal flags after dedupe and confirms persistence', async () => {
    const { service, productEvent } = setup();
    productEvent.createMany.mockResolvedValue({ count: 0 });
    await service.cta(visitorId, '/', 'direct', 'landing_demo', '/', true);
    expect(productEvent.updateMany).toHaveBeenCalledWith({
      where: { visitorId },
      data: { isInternal: true },
    });
    expect(productEvent.updateMany.mock.invocationCallOrder[0]).toBeGreaterThan(
      productEvent.createMany.mock.invocationCallOrder[0],
    );
    productEvent.findFirst.mockResolvedValue({ id: 'earlier-internal-marker' });
    await service.cta(
      visitorId,
      '/demo',
      'direct',
      'demo_register',
      '/',
      false,
    );
    expect(productEvent.createMany.mock.calls[1][0].data[0].isInternal).toBe(
      true,
    );
  });
  it('keeps ordinary collection best-effort but never gives a false internal acknowledgement', async () => {
    const { service, productEvent } = setup();
    productEvent.createMany.mockRejectedValue(new Error('offline'));
    await expect(
      service.cta(visitorId, '/', 'direct', 'landing_demo', '/'),
    ).resolves.toEqual({ success: true });
    await expect(
      service.cta(visitorId, '/', 'direct', 'landing_demo', '/', true),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    productEvent.createMany.mockResolvedValue({ count: 0 });
    productEvent.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.cta(visitorId, '/', 'direct', 'landing_demo', '/', true),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
