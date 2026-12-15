import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import type { Server } from 'node:http';
import request from 'supertest';
import { EventsController } from './events.controller';
import { EventsService } from './events.service';
import { PrismaService } from '../prisma/prisma.service';
import { CASE_TOOL_PATHS } from './case-tool';
import { cleanLanding } from './acquisition';

const path = '/behance-title-generator';
const payload = {
  visitorId: '11111111-1111-4111-8111-111111111111',
  path,
  source: 'cyrillicdesign-lookbook',
  landingPath: path,
  internal: false,
  action: 'generate',
};
type Insert = { data: Record<string, unknown>[]; skipDuplicates: boolean };
const productEvent = {
  findFirst: jest.fn().mockResolvedValue(null),
  createMany: jest
    .fn<Promise<{ count: number }>, [Insert]>()
    .mockResolvedValue({ count: 1 }),
  updateMany: jest.fn().mockResolvedValue({ count: 1 }),
};

describe('Case tool HTTP telemetry', () => {
  let app: INestApplication;
  let server: Server;
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [EventsController],
      providers: [
        EventsService,
        ConfigService,
        { provide: PrismaService, useValue: { productEvent } },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: false,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
    server = app.getHttpServer() as Server;
  });
  beforeEach(() => {
    jest.clearAllMocks();
  });
  afterAll(async () => app.close());

  it('only accepts live tool paths as clean, exact public landing pages', async () => {
    for (const published of CASE_TOOL_PATHS)
      expect(cleanLanding(published)).toBe(published);
    for (const suffix of [
      '/',
      '/draft',
      '#custom',
      '?draft=private',
      '-copy',
    ]) {
      expect(cleanLanding(path + suffix)).toBeNull();
    }
    await request(server)
      .post('/events/visit')
      .set('User-Agent', 'Mozilla/5.0')
      .send(payload)
      .expect(201);
    expect(productEvent.createMany.mock.calls[0][0].data[0]).toMatchObject({
      name: 'PAGE_VISIT',
      landingPath: path,
      entityId: path,
      source: payload.source,
      attributionKind: 'observed-visit',
      trafficClass: 'browser',
    });
  });
  it('writes only allowlisted event data and isolates modes, actions and browser classes', async () => {
    const send = (mode: string, action: string, ua = 'Mozilla/5.0') =>
      request(server)
        .post('/events/case-tool?mode=' + mode)
        .set('User-Agent', ua)
        .send({
          ...payload,
          action,
          description: 'private',
          title: 'private',
          mode: 'private',
          trafficClass: 'private',
        })
        .expect(201, { success: true });
    const names = {
      generate: 'CASE_TOOL_GENERATED',
      copy: 'CASE_TOOL_COPIED',
      save: 'CASE_TOOL_SAVED',
      to_tags: 'CASE_TOOL_TO_TAGS',
    };
    for (const mode of ['custom', 'example']) {
      for (const [action, name] of Object.entries(names)) {
        await send(mode, action);
        const row = productEvent.createMany.mock.calls.at(-1)![0];
        expect(row.skipDuplicates).toBe(true);
        expect(row.data[0]).toMatchObject({
          name,
          entityId: path + '#' + mode,
          visitorId: payload.visitorId,
          landingPath: path,
          trafficClass: 'browser',
          isInternal: false,
          source: payload.source,
          attributionKind: 'client-utility',
        });
      }
    }
    await send('custom', 'generate');
    await send('custom', 'generate', 'Googlebot/1.0');
    const rows = productEvent.createMany.mock.calls.map(
      ([insert]) => insert.data[0],
    );
    expect(new Set(rows.map((r) => r.dedupeKey)).size).toBe(9);
    expect(rows[0].dedupeKey).toBe(rows[8].dedupeKey);
    expect(rows[9].trafficClass).toBe('bot');
    expect(JSON.stringify(rows)).not.toContain('private');
  });
  it('marks existing visitors internal even if a duplicate action was sent', async () => {
    productEvent.createMany.mockResolvedValueOnce({ count: 0 });
    await request(server)
      .post('/events/case-tool?mode=example')
      .send({ ...payload, internal: true })
      .expect(201);
    expect(productEvent.updateMany).toHaveBeenCalledWith({
      where: { visitorId: payload.visitorId },
      data: { isInternal: true },
    });
  });
  it.each([
    '',
    '?mode=',
    '?mode=description',
    '?mode=custom&mode=example',
    '?mode=custom%20',
    '?mode[]=custom',
    '?mode=__proto__',
  ])(
    'rejects a missing, repeated or invalid mode %s even with a body mode',
    async (query) => {
      await request(server)
        .post('/events/case-tool' + query)
        .send({ ...payload, mode: 'custom' })
        .expect(400);
      expect(productEvent.createMany).not.toHaveBeenCalled();
    },
  );
  it.each([
    { path: '/behance-tag-generator' },
    { path: path + '?text=private' },
    { source: 'behance-lookbook-extra' },
    { action: undefined },
    { action: 'edit' },
    { action: 'constructor' },
    { action: ['copy'] },
    { internal: 'false' },
    { landingPath: path + '#private' },
    { visitorId: 'bad' },
  ])('rejects invalid event fields %p', async (fields) => {
    await request(server)
      .post('/events/case-tool?mode=custom')
      .send({ ...payload, ...fields })
      .expect(400);
    expect(productEvent.createMany).not.toHaveBeenCalled();
  });
});
