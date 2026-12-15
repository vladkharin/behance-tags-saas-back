import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { EventsService } from './events.service';
import { TAG_HELPER_EVENTS, TAG_HELPER_PATH } from './tag-helper';

const visitorId = '11111111-1111-4111-8111-111111111111';
type Insert = { data: Record<string, unknown>[]; skipDuplicates: boolean };
function setup() {
  const productEvent = {
    findFirst: jest.fn().mockResolvedValue(null),
    createMany: jest
      .fn<Promise<{ count: number }>, [Insert]>()
      .mockResolvedValue({ count: 1 }),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
  };
  const service = new EventsService(
    { productEvent } as unknown as PrismaService,
    new ConfigService(),
  );
  return { service, productEvent };
}
describe('Tag helper persistence', () => {
  it('records only fixed utility metadata with dedupe, never visits, CTA, signup or input', async () => {
    const { service, productEvent } = setup();
    for (const action of ['prepare', 'copy'] as const) {
      await service.tagHelper(
        visitorId,
        TAG_HELPER_PATH,
        'google',
        action,
        '/',
      );
      await service.tagHelper(
        visitorId,
        TAG_HELPER_PATH,
        'dsgners',
        action,
        '/plans',
      );
      const [first, repeated] = productEvent.createMany.mock.calls
        .slice(-2)
        .map(([call]) => call);
      expect(first).toEqual({
        data: [
          {
            name: TAG_HELPER_EVENTS[action],
            visitorId,
            entityId: TAG_HELPER_PATH,
            source: 'google',
            landingPath: '/',
            attributionKind: 'client-utility',
            isInternal: false,
            trafficClass: 'unknown',
            dedupeKey: `public-v3:unknown:${TAG_HELPER_EVENTS[action]}:client-utility:${visitorId}:${TAG_HELPER_PATH}`,
          },
        ],
        skipDuplicates: true,
      });
      expect(repeated.data[0].dedupeKey).toBe(first.data[0].dedupeKey);
    }
    // There is no source/landing update and no registration claim query.
    expect(productEvent.updateMany).not.toHaveBeenCalled();
    for (const [query] of productEvent.findFirst.mock.calls)
      expect(query).toEqual({
        where: { visitorId, isInternal: true },
        select: { id: true },
      });
  });
  it('validates direct service calls before persistence', async () => {
    const { service, productEvent } = setup();
    for (const [path, action, source, landing] of [
      ['/', 'prepare', 'direct', '/'],
      [TAG_HELPER_PATH, 'arbitrary', 'direct', '/'],
      [TAG_HELPER_PATH, 'copy', 'private@example.test', '/'],
      [TAG_HELPER_PATH, 'copy', 'direct', '/?token=private'],
    ])
      await expect(
        service.tagHelper(visitorId, path, source, action, landing),
      ).rejects.toBeInstanceOf(BadRequestException);
    expect(productEvent.createMany).not.toHaveBeenCalled();
  });
  it('marks existing rows after insert/dedupe and keeps the visitor excluded on later ordinary requests', async () => {
    const { service, productEvent } = setup();
    productEvent.createMany.mockResolvedValue({ count: 0 });
    await service.tagHelper(
      visitorId,
      TAG_HELPER_PATH,
      'direct',
      'prepare',
      '/',
      true,
    );
    expect(productEvent.updateMany).toHaveBeenCalledWith({
      where: { visitorId },
      data: { isInternal: true },
    });
    expect(productEvent.updateMany.mock.invocationCallOrder[0]).toBeGreaterThan(
      productEvent.createMany.mock.invocationCallOrder[0],
    );
    productEvent.findFirst.mockResolvedValue({ id: 'existing-internal' });
    await service.tagHelper(
      visitorId,
      TAG_HELPER_PATH,
      'direct',
      'copy',
      '/',
      false,
    );
    expect(productEvent.createMany.mock.calls[1][0].data[0].isInternal).toBe(
      true,
    );
  });
  it('ordinary telemetry is best-effort while explicit internal acknowledgements require persistence', async () => {
    const { service, productEvent } = setup();
    productEvent.createMany.mockRejectedValue(new Error('offline'));
    await expect(
      service.tagHelper(visitorId, TAG_HELPER_PATH, 'direct', 'copy', '/'),
    ).resolves.toEqual({ success: true });
    await expect(
      service.tagHelper(
        visitorId,
        TAG_HELPER_PATH,
        'direct',
        'copy',
        '/',
        true,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    productEvent.createMany.mockResolvedValue({ count: 0 });
    productEvent.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.tagHelper(
        visitorId,
        TAG_HELPER_PATH,
        'direct',
        'copy',
        '/',
        true,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
