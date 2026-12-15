import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { EventsController, TagHelperDto } from './events.controller';
import { EventsService } from './events.service';
import { TAG_HELPER_PATH } from './tag-helper';
import { ACQUISITION_SOURCES } from './acquisition';

const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: false,
  transformOptions: { enableImplicitConversion: true },
});
const payload = {
  visitorId: '11111111-1111-4111-8111-111111111111',
  path: TAG_HELPER_PATH,
  source: 'dsgners',
  landingPath: '/',
  internal: false,
  action: 'prepare',
};
const transform = async (value: Record<string, unknown>) =>
  (await pipe.transform(value, {
    type: 'body',
    metatype: TagHelperDto,
  })) as TagHelperDto;

describe('Tag helper public DTO boundary', () => {
  it('accepts only fixed utility actions on the single guide with actual boolean flags', async () => {
    for (const action of ['prepare', 'copy'])
      for (const source of ACQUISITION_SOURCES)
        for (const internal of [false, true]) {
          const dto = await transform({ ...payload, action, source, internal });
          expect(dto).toMatchObject({ ...payload, action, source, internal });
        }
    const optional = { ...payload } as Record<string, unknown>;
    delete optional.internal;
    delete optional.landingPath;
    expect(await transform(optional)).toBeInstanceOf(TagHelperDto);
  });
  it.each([
    { path: '/' },
    { path: '/guides/other' },
    { path: `${TAG_HELPER_PATH}/` },
    { path: `${TAG_HELPER_PATH}?email=private@example.test` },
    { path: `${TAG_HELPER_PATH}#fragment` },
    { path: `https://beranked.domcraft.digital${TAG_HELPER_PATH}` },
    { action: 'paste' },
    { action: 'PREPARE' },
    { action: ['prepare'] },
    { action: { value: 'copy' } },
    { action: 1 },
    { visitorId: 'private@example.test' },
    { source: 'untrusted-free-text' },
    { landingPath: '/admin' },
    { landingPath: '/?utm_source=private' },
    { internal: 'false' },
    { internal: 'true' },
    { internal: 0 },
    { internal: [] },
  ])(
    'rejects invalid fixed context %p through the production pipe',
    async (changes) => {
      await expect(
        transform({ ...payload, ...changes }),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );
  it('strips all free input/results/PII before forwarding only six validated fields', async () => {
    const tagHelper = jest.fn().mockResolvedValue({ success: true });
    const controller = new EventsController({
      tagHelper,
    } as unknown as EventsService);
    const dto = await transform({
      ...payload,
      tags: ['private-input'],
      rawInput: 'private-input',
      preparedTags: ['private-result'],
      count: 100,
      utm_source: 'private-campaign',
      email: 'private@example.test',
      referrer: 'https://other.example/?token=private',
      entityId: 'forged',
    });
    expect(Object.keys(dto).sort()).toEqual(Object.keys(payload).sort());
    await controller.tagHelper(dto);
    expect(tagHelper).toHaveBeenCalledWith(
      payload.visitorId,
      TAG_HELPER_PATH,
      'dsgners',
      'prepare',
      '/',
      false,
      'unknown',
    );
    expect(JSON.stringify(tagHelper.mock.calls)).not.toContain('private');
  });
  it('uses the existing anonymous endpoint rate policy', () => {
    const endpoint = Object.getOwnPropertyDescriptor(
      EventsController.prototype,
      'tagHelper',
    )?.value as object;
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', endpoint)).toBe(20);
    expect(Reflect.getMetadata('THROTTLER:TTLdefault', endpoint)).toBe(60000);
  });
});
