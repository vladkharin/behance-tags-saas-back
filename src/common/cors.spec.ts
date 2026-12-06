import { allowedCorsOrigins } from './cors';

describe('CORS origins', () => {
  it('does not trust arbitrary origins or localhost in production', () => {
    expect(allowedCorsOrigins({ NODE_ENV: 'production' })).toEqual([
      'https://beranked.domcraft.digital',
    ]);
  });
  it('supports an explicit deployment allowlist and local development', () => {
    expect(
      allowedCorsOrigins({
        NODE_ENV: 'production',
        CORS_ORIGINS: 'https://example.com, https://app.example.com',
      }),
    ).toEqual(['https://example.com', 'https://app.example.com']);
    expect(
      allowedCorsOrigins({ FRONTEND_URL: 'https://example.com' }),
    ).toContain('http://localhost:5173');
  });
  it.each([
    '*',
    'https://example.com/path',
    'https://user:password@example.com',
  ])('rejects invalid origin %s', (value) => {
    expect(() => allowedCorsOrigins({ CORS_ORIGINS: value })).toThrow();
  });
});
