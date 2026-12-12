import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { ClearPendingProjectDto, RegisterDto } from './dto/auth.dto';

const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: false,
  transformOptions: { enableImplicitConversion: true },
});
const base = { email: 'owner@example.test', password: 'original-password' };
const url = 'https://behance.net/gallery/123456/Private-Link';
const transform = (body: Record<string, unknown>) =>
  pipe.transform(body, {
    type: 'body',
    metatype: RegisterDto,
  }) as Promise<RegisterDto>;

describe('Pending signup project production DTO boundary', () => {
  it('accepts URL-only nested input and strips all client ownership/lifetime fields', async () => {
    const dto = await transform({
      ...base,
      pendingProject: {
        url,
        draftId: 'client-id',
        expiresAt: '2099-01-01',
        userId: 'victim',
      },
      pendingProjectUrl: 'ignored legacy field',
      userId: 'victim',
    });
    expect(dto.pendingProject).toEqual({ url });
    expect(dto).not.toHaveProperty('pendingProjectUrl');
    expect(dto).not.toHaveProperty('userId');
    expect((await transform(base)).pendingProject).toBeUndefined();
  });

  it.each(
    [
      null,
      '',
      123,
      [],
      [url],
      {},
      { url: null },
      { url: 123 },
      { url: [url] },
      { url: {} },
      { url: true },
      { url: 'https://evil.example/gallery/123456' },
      { url: `${url}${'a'.repeat(2048)}` },
    ].map((value, index) => ({ value, index })),
  )(
    'rejects malformed or coerced input $index with no URL in errors',
    async ({ value }) => {
      await expect(
        transform({ ...base, pendingProject: value }),
      ).rejects.toBeInstanceOf(BadRequestException);
      try {
        await transform({ ...base, pendingProject: value });
      } catch (error) {
        expect(
          JSON.stringify((error as BadRequestException).getResponse()),
        ).not.toContain('Private-Link');
      }
    },
  );

  it('accepts only a UUID4 generation for clear and strips caller-supplied owner', async () => {
    const metadata = {
      type: 'body' as const,
      metatype: ClearPendingProjectDto,
    };
    const draftId = '11111111-1111-4111-8111-111111111111';
    expect(
      await pipe.transform({ draftId, userId: 'victim', url }, metadata),
    ).toEqual({ draftId });
    for (const invalid of [
      undefined,
      null,
      '',
      123,
      [draftId],
      {},
      'client-id',
      '11111111-1111-1111-8111-111111111111',
    ]) {
      await expect(
        pipe.transform({ draftId: invalid }, metadata),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });
});
