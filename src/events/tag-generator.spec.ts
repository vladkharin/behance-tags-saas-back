import {
  BadRequestException,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  EventsController,
  TagGeneratorDto,
  VisitDto,
} from './events.controller';
import { EventsService } from './events.service';
import { PrismaService } from '../prisma/prisma.service';
import { TAG_GENERATOR_EVENTS, TAG_GENERATOR_PATH } from './tag-generator';
import { TAG_HELPER_PATH } from './tag-helper';

const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: false,
  transformOptions: { enableImplicitConversion: true },
});
const payload = {
  visitorId: '11111111-1111-4111-8111-111111111111',
  path: TAG_GENERATOR_PATH,
  source: 'dsgners-coffee-tags',
  landingPath: '/',
  internal: false,
  action: 'edit' as const,
};
const transform = async (value: Record<string, unknown>) =>
  (await pipe.transform(value, {
    type: 'body',
    metatype: TagGeneratorDto,
  })) as TagGeneratorDto;

const browser =
  'Mozilla/5.0 (Linux; Android; private) Chrome/141 Safari/537.36';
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
  return { service, controller: new EventsController(service), productEvent };
}
describe('Public picker telemetry', () => {
  it('records only fixed actions and a server-assigned class with the first source', async () => {
    const { controller, productEvent } = setup();
    for (const action of ['edit', 'copy', 'csv'] as const) {
      const dto = await transform({
        ...payload,
        action,
        trafficClass: 'bot',
        rawTags: ['private'],
        input: 'private',
        niche: 'private',
        email: 'private',
        ip: 'private',
        userAgent: 'private',
      });
      expect(Object.keys(dto).sort()).toEqual(Object.keys(payload).sort());
      await controller.tagGenerator(dto, browser);
      await controller.tagGenerator(
        { ...dto, source: 'google', landingPath: '/demo' },
        browser,
      );
      const [first, second] = productEvent.createMany.mock.calls
        .slice(-2)
        .map(([v]) => v);
      expect(first).toEqual({
        data: [
          {
            name: TAG_GENERATOR_EVENTS[action],
            visitorId: payload.visitorId,
            entityId: TAG_GENERATOR_PATH,
            source: payload.source,
            landingPath: '/',
            attributionKind: 'client-utility',
            isInternal: false,
            trafficClass: 'browser',
            dedupeKey: `public-v3:browser:${TAG_GENERATOR_EVENTS[action]}:client-utility:${payload.visitorId}:${TAG_GENERATOR_PATH}`,
          },
        ],
        skipDuplicates: true,
      });
      expect(second.data[0].dedupeKey).toBe(first.data[0].dedupeKey);
    }
    const keys = productEvent.createMany.mock.calls.map(
      ([v]) => v.data[0].dedupeKey,
    );
    expect(new Set(keys).size).toBe(3);
    expect(JSON.stringify(productEvent.createMany.mock.calls)).not.toContain(
      'private',
    );
  });

  it.each([
    { path: '/' },
    { path: TAG_HELPER_PATH },
    { path: TAG_GENERATOR_PATH + '?niche=private' },
    { action: 'prepare' },
    { action: 'arbitrary' },
    { action: ['copy'] },
    { action: 'COPY' },
    { action: {} },
    { source: 'private@example.test' },
    { landingPath: '/demo?private=1' },
    { visitorId: 'invalid' },
    { internal: 'false' },
    { internal: 'true' },
    { internal: 1 },
  ])('rejects invalid picker fields %p', async (fields) => {
    await expect(transform({ ...payload, ...fields })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('deduplicates within a mode and stores only an allowlisted suffix', async () => {
    const { controller, productEvent } = setup();
    const dto = await transform({
      ...payload,
      mode: 'private',
      description: 'private',
    });
    for (const mode of [
      undefined,
      'description',
      'manual',
      'example',
      'description',
    ]) {
      await controller.tagGenerator(dto, browser, mode);
    }
    const rows = productEvent.createMany.mock.calls.map(([v]) => v.data[0]);
    expect(rows.map((row) => row.entityId)).toEqual(
      ['', '#description', '#manual', '#example', '#description'].map(
        (suffix) => TAG_GENERATOR_PATH + suffix,
      ),
    );
    expect(new Set(rows.map((row) => row.dedupeKey)).size).toBe(4);
    expect(rows[1].dedupeKey).toEqual(rows[4].dedupeKey);
    expect(JSON.stringify(rows)).not.toContain('private');
  });

  it.each([
    { mode: '' },
    { mode: null },
    { mode: ['manual'] },
    { mode: ['manual', 'example'] },
    { mode: 'description#manual' },
    { mode: 'MANUAL' },
    { mode: 'example ' },
    { mode: 'private' },
    { mode: {} },
    { mode: 1 },
  ])('rejects invalid mode queries %p before writing', async ({ mode }) => {
    const { controller, productEvent } = setup();
    await expect(
      controller.tagGenerator(payload, browser, mode),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(productEvent.createMany).not.toHaveBeenCalled();
  });

  it('validates direct calls before writing', async () => {
    const { service, productEvent } = setup();
    for (const [path, action] of [
      [TAG_HELPER_PATH, 'copy'],
      [TAG_GENERATOR_PATH, 'prepare'],
      [TAG_GENERATOR_PATH, '__proto__'],
    ])
      await expect(
        service.tagGenerator(payload.visitorId, path, 'direct', action),
      ).rejects.toBeInstanceOf(BadRequestException);
    expect(productEvent.createMany).not.toHaveBeenCalled();
  });

  it('never promotes a string QA flag on a visit', async () => {
    await expect(
      pipe.transform(
        { ...payload, internal: 'false' },
        { type: 'body', metatype: VisitDto },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('keeps traffic classes independent for the same visitor on every public endpoint', async () => {
    const { controller, productEvent } = setup();
    for (const ua of [
      'Google-InspectionTool/1.0',
      'BeRanked-Internal-QA/1.0',
      undefined,
      browser,
    ]) {
      await controller.visit(payload, ua);
      await controller.cta({ ...payload, cta: 'generator_register' }, ua);
      await controller.tagHelper(
        { ...payload, path: TAG_HELPER_PATH, action: 'copy' },
        ua,
      );
      await controller.tagGenerator(payload, ua);
    }
    const data = productEvent.createMany.mock.calls.map(([v]) => v.data[0]);
    expect(data.map((row) => row.trafficClass)).toEqual(
      ['bot', 'probe', 'unknown', 'browser'].flatMap((c) =>
        Array<string>(4).fill(c),
      ),
    );
    expect(new Set(data.map((row) => row.dedupeKey)).size).toBe(16);
    expect(data.every((row) => row.isInternal === false)).toBe(true);
    expect(productEvent.updateMany).not.toHaveBeenCalled();
  });

  it('propagates explicit QA after dedupe and confirms the marker was persisted', async () => {
    const { controller, productEvent } = setup();
    productEvent.createMany.mockResolvedValue({ count: 0 });
    await controller.tagGenerator({ ...payload, internal: true }, browser);
    expect(productEvent.updateMany).toHaveBeenCalledWith({
      where: { visitorId: payload.visitorId },
      data: { isInternal: true },
    });
    productEvent.findFirst.mockResolvedValue({ id: 'marked' });
    await controller.tagGenerator({ ...payload, action: 'csv' }, browser);
    expect(productEvent.createMany.mock.calls[1][0].data[0].isInternal).toBe(
      true,
    );
    productEvent.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      controller.tagGenerator({ ...payload, internal: true }, browser),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    productEvent.createMany.mockRejectedValue(new Error('offline'));
    await expect(controller.tagGenerator(payload, browser)).resolves.toEqual({
      success: true,
    });
  });
});
