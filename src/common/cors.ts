const PRODUCTION_ORIGIN = 'https://beranked.domcraft.digital';

export function allowedCorsOrigins(env: NodeJS.ProcessEnv): string[] {
  const configured = env.CORS_ORIGINS || env.FRONTEND_URL || PRODUCTION_ORIGIN;
  const origins = new Set(
    configured
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  );
  if (env.NODE_ENV !== 'production') {
    for (const port of [5173, 4173]) {
      origins.add(`http://localhost:${port}`);
      origins.add(`http://127.0.0.1:${port}`);
    }
  }
  for (const origin of origins) {
    const url = new URL(origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) {
      throw new Error(
        'CORS_ORIGINS must contain HTTP(S) origins without paths or credentials',
      );
    }
  }
  return [...origins];
}
