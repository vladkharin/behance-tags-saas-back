export const PENDING_PROJECT_TTL_MS = 24 * 60 * 60 * 1000;
export const PENDING_PROJECT_URL_MAX_LENGTH = 2048;

/** Same public-link grammar as the frontend; performs no network requests. */
export function normalizeBehanceProjectUrl(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    value.length > PENDING_PROJECT_URL_MAX_LENGTH ||
    // eslint-disable-next-line no-control-regex -- Reject controls before WHATWG parsing can silently remove them.
    /[\u0000-\u001f\u007f\\]/.test(value)
  )
    return null;

  try {
    const parsed = new URL(value.trim());
    if (
      parsed.protocol !== 'https:' ||
      !['behance.net', 'www.behance.net'].includes(
        parsed.hostname.toLowerCase(),
      ) ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      !/^\/gallery\/[1-9]\d*(?:\/|$)/.test(parsed.pathname)
    )
      return null;
    // Keep the entire validated public pathname; query/fragment are not intent.
    const canonical = `https://www.behance.net${parsed.pathname}`;
    return canonical.length <= PENDING_PROJECT_URL_MAX_LENGTH
      ? canonical
      : null;
  } catch {
    return null;
  }
}

export const isPendingProjectDraftId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
