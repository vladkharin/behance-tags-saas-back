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
const descriptions = '/behance-description-generator';
const covers = '/behance-cover-checker';
const audit = '/behance-project-audit';
const competitors = '/behance-competitor-analysis';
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

  it.each(CASE_TOOL_PATHS)(
    'accepts %s as an exact public landing',
    async (tool) => {
      expect(cleanLanding(tool)).toBe(tool);
      for (const suffix of [
        '/',
        '/draft',
        '#custom',
        '?draft=private',
        '-copy',
      ]) {
        expect(cleanLanding(tool + suffix)).toBeNull();
      }
      await request(server)
        .post('/events/visit')
        .set('User-Agent', 'Mozilla/5.0')
        .send({ ...payload, path: tool, landingPath: tool })
        .expect(201);
      expect(productEvent.createMany.mock.calls[0][0].data[0]).toMatchObject({
        name: 'PAGE_VISIT',
        landingPath: tool,
        entityId: tool,
        source: payload.source,
        attributionKind: 'observed-visit',
        trafficClass: 'browser',
      });
    },
  );
  it('writes only allowlisted event data and isolates tools, modes, actions and browser classes', async () => {
    const send = (
      tool: string,
      mode: string,
      action: string,
      ua = 'Mozilla/5.0',
    ) =>
      request(server)
        .post('/events/case-tool?mode=' + mode)
        .set('User-Agent', ua)
        .send({
          ...payload,
          path: tool,
          action,
          tags: ['private'],
          filename: 'private.txt',
          image: 'data:image/png;base64,private',
          width: 87654,
          height: 54321,
          crop: { x: 87, y: 33 },
          project: { title: 'private', sections: ['private'] },
          url: 'https://www.behance.net/gallery/123/private',
          date: '2026-12-01',
          competitors: [{ title: 'private', date: '2026-11-17', views: 999 }],
          photo: 'data:image/jpeg;base64,private',
          score: 42,
          advice: ['private'],
          report: 'private',
          description: 'private',
          title: 'private',
          mode: 'private',
          trafficClass: 'private',
        })
        .expect(201, { success: true });
    const common = {
      generate: 'CASE_TOOL_GENERATED',
      copy: 'CASE_TOOL_COPIED',
      save: 'CASE_TOOL_SAVED',
      to_tags: 'CASE_TOOL_TO_TAGS',
    };
    const checks = {
      check: 'CASE_TOOL_CHECKED',
      recheck: 'CASE_TOOL_RECHECKED',
      download: 'CASE_TOOL_DOWNLOAD_STARTED',
      copy: 'CASE_TOOL_COPIED',
    };
    const actions = {
      [path]: { ...common, to_description: 'CASE_TOOL_TO_DESCRIPTION' },
      [descriptions]: { ...common, download: 'CASE_TOOL_DOWNLOAD_STARTED' },
      [covers]: checks,
      [audit]: checks,
      [competitors]: checks,
    };
    for (const tool of CASE_TOOL_PATHS) {
      const names = {
        ...actions[tool],
        revision_compare: 'CASE_TOOL_REVISION_COMPARED',
        revision_copy: 'CASE_TOOL_REVISION_COPIED',
        revision_download: 'CASE_TOOL_REVISION_DOWNLOAD_STARTED',
      };
      for (const mode of ['custom', 'example']) {
        for (const [action, name] of Object.entries(names)) {
          await send(tool, mode, action);
          const row = productEvent.createMany.mock.calls.at(-1)![0];
          expect(row.skipDuplicates).toBe(true);
          expect(row.data[0]).toEqual({
            name,
            dedupeKey: `public-v3:browser:${name}:client-utility:${payload.visitorId}:${tool}#${mode}`,
            entityId: tool + '#' + mode,
            visitorId: payload.visitorId,
            landingPath: path,
            trafficClass: 'browser',
            isInternal: false,
            source: payload.source,
            attributionKind: 'client-utility',
          });
        }
      }
    }
    await send(path, 'custom', 'generate');
    await send(covers, 'custom', 'check', 'Googlebot/1.0');
    const rows = productEvent.createMany.mock.calls.map(
      ([insert]) => insert.data[0],
    );
    expect(new Set(rows.map((r) => r.dedupeKey)).size).toBe(75);
    expect(rows[0].dedupeKey).toBe(rows.at(-2)?.dedupeKey);
    expect(rows.at(-1)?.trafficClass).toBe('bot');
    expect(JSON.stringify(rows)).not.toContain('private');
  });
  it.each(CASE_TOOL_PATHS)(
    'marks %s visitors internal even on a duplicate action',
    async (tool) => {
      productEvent.createMany.mockResolvedValueOnce({ count: 0 });
      await request(server)
        .post('/events/case-tool?mode=example')
        .send({ ...payload, path: tool, action: 'copy', internal: true })
        .expect(201);
      expect(productEvent.updateMany).toHaveBeenCalledWith({
        where: { visitorId: payload.visitorId },
        data: { isInternal: true },
      });
    },
  );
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
    { path, action: 'download' },
    { path: descriptions, action: 'to_description' },
    { path, action: 'check' },
    { path, action: 'recheck' },
    { path: descriptions, action: 'check' },
    { path: descriptions, action: 'recheck' },
    { path: covers, action: 'generate' },
    { path: covers, action: 'save' },
    { path: covers, action: 'to_tags' },
    { path: covers, action: 'to_description' },
    { path: covers, action: 'check?file=private' },
    { path: covers + '?file=private', action: 'check' },
    { path: audit, action: 'generate' },
    { path: audit, action: 'save' },
    { path: audit, action: 'to_tags' },
    { path: audit, action: 'to_description' },
    { path: audit, action: 'check?project=private' },
    { path: audit + '?title=private', action: 'check' },
    { path: audit, action: 'copy', landingPath: audit + '#private' },
    { path: competitors, action: 'generate' },
    { path: competitors, action: 'save' },
    { path: competitors, action: 'to_tags' },
    { path: competitors, action: 'to_description' },
    { path: competitors, action: 'to_monitoring' },
    { path: competitors, action: 'check?date=2026-12-01' },
    { path: competitors + '?url=private', action: 'check' },
    {
      path: competitors,
      action: 'check',
      landingPath: competitors + '#private',
    },
    { path: descriptions, action: 'download?text=private' },
    { path: descriptions + '#draft', action: 'download' },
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
