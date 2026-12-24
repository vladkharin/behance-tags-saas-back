import { validate } from 'class-validator';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { RegisterDto } from '../auth/dto/auth.dto';
import { CtaDto, TagHelperDto, VisitDto } from './events.controller';
import { ACQUISITION_SOURCES, validSource } from './acquisition';
import { placements } from './placements';

describe('Acquisition boundary DTOs', () => {
  it('keeps the Telegram channel names tied to their directory IDs', () => {
    expect(placements).toMatchObject({
      'site-213': 'UX Horn',
      'site-214': 'UX Live',
      'site-215': 'Nowadesign',
      'site-216': 'DESIGN WORLD',
      'site-217': 'PSDuck',
      'site-218': 'MOCKUP WORLD',
      'site-219': 'VISUALITY',
    });
  });

  it('accepts only the exact generator path and strips tags and free text before attribution', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: false,
      transformOptions: { enableImplicitConversion: true },
    });
    const path = '/behance-tag-generator';
    const input = {
      visitorId: '11111111-1111-4111-8111-111111111111',
      path,
      source: 'google',
      landingPath: path,
      cta: 'generator_register',
      acquisitionSource: 'google',
      acquisitionLandingPath: path,
      email: 'reader@example.test',
      password: 'password',
      tags: ['private-tag'],
      prompt: 'private-input',
    };
    for (const metatype of [VisitDto, CtaDto, RegisterDto]) {
      const meta = { type: 'body' as const, metatype };
      const dto: unknown = await pipe.transform({ ...input }, meta);
      expect(dto).toMatchObject(
        metatype === RegisterDto
          ? { acquisitionLandingPath: path }
          : { path, landingPath: path },
      );
      expect(dto).not.toHaveProperty('tags');
      expect(dto).not.toHaveProperty('prompt');
      const fields =
        metatype === RegisterDto
          ? ['acquisitionLandingPath']
          : ['path', 'landingPath'];
      for (const field of fields) {
        for (const suffix of [
          '/',
          '/brand',
          '?tags=brand',
          '#tags',
          '-other',
        ]) {
          await expect(
            pipe.transform({ ...input, [field]: path + suffix }, meta),
          ).rejects.toBeInstanceOf(BadRequestException);
        }
      }
    }
    await expect(
      pipe.transform(
        { ...input, action: 'prepare' },
        { type: 'body', metatype: TagHelperDto },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('accepts legacy clients and optional new client fields including campaign', async () => {
    expect(
      await validate(
        Object.assign(new VisitDto(), {
          visitorId: '11111111-1111-4111-8111-111111111111',
          path: '/',
          source: 'direct',
        }),
      ),
    ).toEqual([]);
    expect(
      await validate(
        Object.assign(new VisitDto(), {
          visitorId: '11111111-1111-4111-8111-111111111111',
          path: '/auth',
          source: 'campaign',
          landingPath: '/guides/case',
          internal: true,
        }),
      ),
    ).toEqual([]);
    expect(
      await validate(
        Object.assign(new RegisterDto(), {
          email: 'person@example.test',
          password: 'password',
          visitorId: '11111111-1111-4111-8111-111111111111',
          acquisitionSource: 'campaign',
          acquisitionLandingPath: '/plans',
          analyticsInternal: true,
        }),
      ),
    ).toEqual([]);
  });
  it('rejects PII/query leakage and non-boolean opt-out values', async () => {
    const errors = await validate(
      Object.assign(new RegisterDto(), {
        email: 'person@example.test',
        password: 'password',
        acquisitionLandingPath: '/auth?token=private',
        analyticsInternal: 'false',
      }),
    );
    expect(errors.map((error) => error.property).sort()).toEqual([
      'acquisitionLandingPath',
      'analyticsInternal',
    ]);
  });
  it('accepts each fixed source, including dsgners, behance and dprofile, through the production pipe for visits, signup and CTA', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: false,
      transformOptions: { enableImplicitConversion: true },
    });
    const sites = ACQUISITION_SOURCES.filter((s) => s.startsWith('site-'));
    expect(new Set(sites).size).toBe(207);
    expect(sites).toEqual(
      Array.from({ length: 219 }, (_, i) => i + 1)
        .filter((id) => id <= 30 || id >= 43)
        .map((id) => 'site-' + String(id).padStart(3, '0')),
    );
    expect(ACQUISITION_SOURCES).toEqual([
      ...sites,
      'direct',
      'google',
      'yandex',
      'referral',
      'campaign',
      'dsgners',
      'dsgners-case-presentation',
      'dsgners-uiux-query-selection',
      'dsgners-coffee-tags',
      'dsgners-schedule',
      'dsgners-slot',
      'dprofile-slot',
      'behance-slot',
      'compare-telegram',
      'compare-course',
      'compare-article',
      'compare-share',
      'rank-behance',
      'rank-tg-01',
      'rank-tg-02',
      'rank-tg-03',
      'rank-tg-04',
      'rank-tg-05',
      'dsgners-lookbook',
      'dprofile-lookbook',
      'behance-lookbook',
      'cyrillicdesign-lookbook',
      'behance',
      'dprofile',
    ]);
    expect(ACQUISITION_SOURCES).toContain('dprofile');
    for (const source of ACQUISITION_SOURCES) {
      expect(validSource(source)).toBe(true);
      for (const metatype of [VisitDto, CtaDto, RegisterDto]) {
        const dto = (await pipe.transform(
          {
            visitorId: '11111111-1111-4111-8111-111111111111',
            path: '/',
            source,
            landingPath: '/',
            cta: 'landing_register',
            email: 'reader@example.test',
            password: 'password',
            acquisitionSource: source,
            acquisitionLandingPath: '/',
            utm_source: source === 'behance' ? 'behance' : 'dsgners',
            utm_medium: source === 'behance' ? 'portfolio' : 'article',
            utm_campaign:
              source === 'behance'
                ? 'beranked-uiux-20261210'
                : 'behance-stats-20261210',
          },
          { type: 'body', metatype },
        )) as VisitDto | RegisterDto;
        expect(dto).toBeInstanceOf(metatype);
        expect(dto).not.toHaveProperty('utm_source');
        expect(dto).not.toHaveProperty('utm_medium');
        expect(dto).not.toHaveProperty('utm_campaign');
        if (dto instanceof RegisterDto)
          expect(dto.acquisitionSource).toBe(source);
        else expect(dto.source).toBe(source);
      }
    }
    // The attribution fields remain optional for pre-measurement signup clients.
    await expect(
      pipe.transform(
        { email: 'reader@example.test', password: 'password' },
        { type: 'body', metatype: RegisterDto },
      ),
    ).resolves.toBeInstanceOf(RegisterDto);
  });
  it('rejects arbitrary or decorated sources without widening the category into free text', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: false,
      transformOptions: { enableImplicitConversion: true },
    });
    for (const source of [
      'DSGNERS',
      'dsgners-schedule-extra',
      'beranked-schedule-p06-202612',
      'site-000',
      'site-031',
      'site-042',
      'site-220',
      'site-216-extra',
      'site-001-extra',
      'dsgners-slot-extra',
      'beranked-slot-p05-202612',
      'dsgners-lookbook-extra',
      'behance-lookbook ',
      'Dprofile-lookbook',
      'cyrillicdesign-lookbook?private=1',
      'dsgners-case-presentation-extra',
      'prefix-dsgners-case-presentation',
      'dsgners-uiux-query-selection-extra',
      'prefix-dsgners-uiux-query-selection',
      'Dsgners-case-presentation',
      'dsgners-uiux-query-selection ',
      'dsgners ',
      'dsgners.ru',
      'BEHANCE',
      'behance ',
      'behance.net',
      'Dprofile',
      'dprofile ',
      'dprofile.ru',
      'newsletter',
      'https://dsgners.com/?email=private@example.test',
      'utm_source=dsgners&utm_medium=article',
    ]) {
      expect(validSource(source)).toBe(false);
      for (const metatype of [VisitDto, CtaDto, RegisterDto])
        await expect(
          pipe.transform(
            {
              visitorId: '11111111-1111-4111-8111-111111111111',
              path: '/',
              source,
              cta: 'landing_register',
              email: 'reader@example.test',
              password: 'password',
              acquisitionSource: source,
            },
            { type: 'body', metatype },
          ),
        ).rejects.toBeInstanceOf(BadRequestException);
    }
  });
});
