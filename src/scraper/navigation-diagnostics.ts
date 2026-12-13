import type { HTTPRequest, HTTPResponse, Page } from 'puppeteer';

const HEADER_NAMES = [
  'akamai-grn',
  'cf-mitigated',
  'cf-ray',
  'content-type',
  'location',
  'proxy-authenticate',
  'retry-after',
  'server',
  'server-timing',
  'via',
  'www-authenticate',
  'x-adobe-request-id',
  'x-akamai-transformed',
  'x-amz-cf-id',
  'x-cache',
  'x-cache-status',
  'x-fastly-request-id',
  'x-request-id',
  'x-served-by',
] as const;
const SERVER_KINDS = [
  'cloudflare',
  'fastly',
  'cloudfront',
  'nginx',
  'envoy',
] as const;
type ServerKind = (typeof SERVER_KINDS)[number] | 'akamai' | 'other' | 'absent';
const EXCEPTION_CLASSES = [
  'Error',
  'TypeError',
  'TimeoutError',
  'ProtocolError',
  'TargetCloseError',
] as const;
const NETWORK_CODES = [
  'net::ERR_TUNNEL_CONNECTION_FAILED',
  'net::ERR_PROXY_CONNECTION_FAILED',
  'net::ERR_INVALID_AUTH_CREDENTIALS',
  'net::ERR_CONNECTION_RESET',
  'net::ERR_CONNECTION_REFUSED',
  'net::ERR_CONNECTION_CLOSED',
  'net::ERR_TIMED_OUT',
  'net::ERR_NAME_NOT_RESOLVED',
  'net::ERR_CERT_AUTHORITY_INVALID',
  'net::ERR_HTTP_RESPONSE_CODE_FAILURE',
  'net::ERR_TOO_MANY_REDIRECTS',
  'net::ERR_ABORTED',
  'net::ERR_FAILED',
] as const;

type NetworkCode = (typeof NETWORK_CODES)[number] | 'UNKNOWN_NETWORK_FAILURE';
export type NavigationFailureDescriptor = {
  event: 'behance_navigation_failure';
  stage: 'metadata' | 'session';
  outcome: 'http_response' | 'navigation_exception' | 'no_response';
  status: number | null;
  exceptionClass: (typeof EXCEPTION_CLASSES)[number] | 'UnknownError' | null;
  networkCode: NetworkCode | null;
  headerNames: Array<(typeof HEADER_NAMES)[number]>;
  serverKind: ServerKind | null;
  finalHostExpected: boolean | null;
  galleryIdMatchesExpected: boolean | null;
  redirectCount: number | null;
  tlsDetailsPresent: boolean | null;
  fromServiceWorker: boolean | null;
  fromCache: boolean | null;
};

function read<T>(operation: () => T, fallback: T): T {
  try {
    return operation();
  } catch {
    return fallback;
  }
}

function networkCode(value: unknown): NetworkCode {
  if (typeof value !== 'string') return 'UNKNOWN_NETWORK_FAILURE';
  const token = value.match(/(?:^|\s)(net::ERR_[A-Z_]+)(?=$|\s)/)?.[1];
  return (
    NETWORK_CODES.find((known) => known === token) ?? 'UNKNOWN_NETWORK_FAILURE'
  );
}

function boolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function serverKind(headers: Record<string, string>): ServerKind {
  if (!Object.prototype.hasOwnProperty.call(headers, 'server')) return 'absent';
  const value: unknown = headers.server;
  if (typeof value !== 'string' || value.length > 256) return 'other';
  const token = value
    .trim()
    .toLowerCase()
    .split(/[\s/;,-]/, 1)[0];
  if (['akamai', 'akamaighost', 'akamainetstorage'].includes(token))
    return 'akamai';
  return SERVER_KINDS.find((known) => known === token) ?? 'other';
}

// Observe just one existing goto. Only server is read into a bounded enum;
// no raw header values, URLs, bodies, cookies or exception text reach logs.
// Server/CDN markers and TLS presence are hints, not proof of response origin.
export function observeNavigationFailure(
  page: Page,
  context: { stage: 'metadata' | 'session'; galleryId?: string },
  log: (descriptor: NavigationFailureDescriptor) => void,
) {
  let failedCode: NetworkCode | null = null;
  const onRequestFailed = (request: HTTPRequest) => {
    read(() => {
      if (
        request.isNavigationRequest() &&
        request.frame() === page.mainFrame()
      ) {
        failedCode = networkCode(request.failure()?.errorText);
      }
    }, undefined);
  };
  // Diagnostics must also tolerate unavailable/detached CDP state.
  read(() => page.on('requestfailed', onRequestFailed), undefined);

  const empty = (): NavigationFailureDescriptor => ({
    event: 'behance_navigation_failure',
    stage: context.stage,
    outcome: 'no_response',
    status: null,
    exceptionClass: null,
    networkCode: failedCode,
    headerNames: [],
    serverKind: null,
    finalHostExpected: null,
    galleryIdMatchesExpected: null,
    redirectCount: null,
    tlsDetailsPresent: null,
    fromServiceWorker: null,
    fromCache: null,
  });
  const emit = (descriptor: NavigationFailureDescriptor) => {
    read(() => log(descriptor), undefined);
  };

  return {
    httpFailure(response: HTTPResponse | null, status: number | null) {
      const descriptor = empty();
      if (response) {
        descriptor.outcome = 'http_response';
        descriptor.status =
          status !== null &&
          Number.isInteger(status) &&
          status >= 100 &&
          status <= 599
            ? status
            : null;
        const headers = read(() => response.headers(), null);
        if (headers !== null) {
          descriptor.headerNames = read(
            () =>
              HEADER_NAMES.filter((name) =>
                Object.prototype.hasOwnProperty.call(headers, name),
              ),
            [],
          );
          descriptor.serverKind = read(() => serverKind(headers), null);
        }
        const finalUrl = read(() => new URL(response.url()), null);
        if (finalUrl) {
          descriptor.finalHostExpected =
            finalUrl.protocol === 'https:' &&
            ['www.behance.net', 'behance.net'].includes(finalUrl.hostname);
          if (context.galleryId !== undefined) {
            descriptor.galleryIdMatchesExpected =
              finalUrl.pathname.match(/^\/gallery\/(\d+)(?:\/|$)/)?.[1] ===
              context.galleryId;
          }
        }
        descriptor.redirectCount = read(() => {
          const count = response.request().redirectChain().length;
          return Number.isSafeInteger(count) && count >= 0
            ? Math.min(count, 20)
            : null;
        }, null);
        descriptor.tlsDetailsPresent = read(
          () => Boolean(response.securityDetails()),
          null,
        );
        descriptor.fromServiceWorker = read(
          () => boolean(response.fromServiceWorker()),
          null,
        );
        descriptor.fromCache = read(() => boolean(response.fromCache()), null);
      }
      emit(descriptor);
    },
    exception(error: unknown) {
      const descriptor = empty();
      descriptor.outcome = 'navigation_exception';
      descriptor.exceptionClass = read(() => {
        const name = (error as { name?: unknown } | null)?.name;
        return (
          EXCEPTION_CLASSES.find((known) => known === name) ?? 'UnknownError'
        );
      }, 'UnknownError');
      descriptor.networkCode =
        failedCode ??
        read(
          () => networkCode((error as { message?: unknown } | null)?.message),
          'UNKNOWN_NETWORK_FAILURE',
        );
      emit(descriptor);
    },
    dispose() {
      read(() => page.off('requestfailed', onRequestFailed), undefined);
    },
  };
}
