import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CtaDto, EventsController } from './events.controller';
import { EventsService } from './events.service';
const payload = {
  visitorId: '11111111-1111-4111-8111-111111111111',
  path: '/guides/case',
  source: 'google',
  landingPath: '/guides/case',
  cta: 'guide_register',
  internal: false,
};
// Match src/main.ts, including conversion and unknown-property stripping.
const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: false,
  transformOptions: { enableImplicitConversion: true },
});
async function transform(value: Record<string, unknown>): Promise<CtaDto> {
  const result: unknown = await pipe.transform(value, {
    type: 'body',
    metatype: CtaDto,
  });
  return result as CtaDto;
}
describe('Public CTA production validation pipeline', () => {
  it('accepts all fixed CTA names and preserves real boolean flags', async () => {
    for (const [cta, path] of [
      ['landing_register', '/'],
      ['landing_project_submit', '/'],
      ['landing_demo', '/'],
      ['guide_register', '/guides/case'],
      ['guide_demo', '/guides/case'],
      ['demo_register', '/demo'],
      ['generator_register', '/behance-tag-generator'],
      ['guide_tags_generator', '/guides/kak-pravilno-podbirat-tegi-na-behance'],
      ['demo_project_submit', '/demo'],
      [
        'guide_tags_project_submit',
        '/guides/kak-pravilno-podbirat-tegi-na-behance',
      ],
      [
        'guide_stats_project_submit',
        '/guides/statistika-behance-i-pozicii-po-tegam',
      ],
    ]) {
      for (const internal of [false, true]) {
        const result = await transform({ ...payload, cta, path, internal });
        expect(result).toBeInstanceOf(CtaDto);
        expect(result.cta).toBe(cta);
        expect(result.internal).toBe(internal);
      }
    }
    const omitted = { ...payload } as Record<string, unknown>;
    delete omitted.internal;
    expect((await transform(omitted)).internal).toBeUndefined();
  });
  it.each(
    ['false', 'true', '0', '1', 0, 1, [], {}].map((value) => ({ value })),
  )(
    'rejects raw malformed internal=$value instead of coercing it',
    async ({ value }) => {
      await expect(
        transform({ ...payload, internal: value }),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );
  it('rejects invalid defined fields through the actual transform/validation pipeline', async () => {
    for (const changes of [
      { visitorId: 'free-text' },
      { path: '/auth?email=private@example.test' },
      { source: 'https://google.com/search?q=private' },
      { landingPath: '/plans#token' },
      { cta: 'private@example.test' },
    ]) {
      await expect(
        transform({ ...payload, ...changes }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });
  it('strips unknown entity/UTM/PII fields rather than claiming they cause HTTP 400', async () => {
    const result = await transform({
      ...payload,
      entityId: 'unsafe-entity',
      utm_source: 'private-campaign',
      email: 'private@example.test',
      referrer: 'https://other.example/?token=private',
      ip: '192.0.2.1',
      projectUrl: 'https://www.behance.net/gallery/123/private-project',
    });
    expect(Object.keys(result).sort()).toEqual(Object.keys(payload).sort());
    expect(result).toMatchObject(payload);
    expect(JSON.stringify(result)).not.toContain('private');
  });
  it('forwards only validated fields to persistence and never reaches it for string flags', async () => {
    const cta = jest.fn().mockResolvedValue({ success: true });
    const controller = new EventsController({
      cta,
    } as unknown as EventsService);
    await controller.cta(
      await transform({
        ...payload,
        entityId: 'unsafe',
        utm_source: 'private',
      }),
    );
    expect(cta).toHaveBeenCalledWith(
      payload.visitorId,
      payload.path,
      payload.source,
      payload.cta,
      payload.landingPath,
      false,
      'unknown',
    );
    cta.mockClear();
    await expect(
      transform({ ...payload, internal: 'false' }).then((dto) =>
        controller.cta(dto),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(cta).not.toHaveBeenCalled();
  });
});
