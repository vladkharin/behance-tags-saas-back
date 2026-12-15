import { validate } from 'class-validator';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { RegisterDto } from '../auth/dto/auth.dto';
import { CtaDto, TagHelperDto, VisitDto } from './events.controller';
import { ACQUISITION_SOURCES, validSource } from './acquisition';
describe('Acquisition boundary DTOs', () => {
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

  it.each([
    '/behance-title-generator',
    '/behance-description-generator',
    '/behance-cover-checker',
    '/behance-project-audit',
    '/behance-competitor-analysis',
  ])('keeps signup working for a cached tool at %s', async (path) => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    });
    const registration = (landing: string) =>
      pipe.transform(
        {
          email: 'reader@example.test',
          password: 'password',
          acquisitionSource: 'dsgners-lookbook',
          acquisitionLandingPath: landing,
        },
        { type: 'body', metatype: RegisterDto },
      );
    await expect(registration(path)).resolves.toMatchObject({
      acquisitionLandingPath: path,
      acquisitionSource: 'dsgners-lookbook',
    });
    for (const suffix of ['/', '/private', '?text=private', '#details']) {
      await expect(registration(path + suffix)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }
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
    expect(ACQUISITION_SOURCES).toEqual([
      'direct',
      'google',
      'yandex',
      'referral',
      'campaign',
      'dsgners',
      'dsgners-case-presentation',
      'dsgners-uiux-query-selection',
      'dsgners-coffee-tags',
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
