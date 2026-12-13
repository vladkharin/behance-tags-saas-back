import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import type { HTTPRequest, HTTPResponse, Page } from 'puppeteer';
import { PrismaService } from '../prisma/prisma.service';
import { ScraperService } from './scraper.service';
import {
  observeNavigationFailure,
  type NavigationFailureDescriptor,
} from './navigation-diagnostics';

const SECRET = 'private-cookie-proxy-password-user@example.test';
const URL = `https://www.behance.net/gallery/123/${SECRET}?token=${SECRET}`;

function harness() {
  const frame = {};
  const page = Object.assign(new EventEmitter(), {
    mainFrame: () => frame,
    goto: jest.fn<Promise<HTTPResponse | null>, []>(),
    waitForSelector: jest.fn<Promise<void>, []>(),
    evaluate: jest.fn<Promise<unknown>, []>(),
  });
  const asPage = page as unknown as Page;
  const log = jest.fn<void, [NavigationFailureDescriptor]>();
  const request = (
    errorText: string,
    options: { navigation?: boolean; iframe?: boolean } = {},
  ) =>
    ({
      isNavigationRequest: () => options.navigation ?? true,
      frame: () => (options.iframe ? {} : frame),
      failure: () => ({ errorText }),
    }) as unknown as HTTPRequest;
  return { page, asPage, log, request };
}

function response(overrides: Partial<HTTPResponse> = {}): HTTPResponse {
  return {
    status: () => 403,
    ok: () => false,
    url: () => URL,
    headers: () => ({
      server: SECRET,
      'cf-ray': SECRET,
      'set-cookie': SECRET,
      authorization: SECRET,
      [`x-private-${SECRET}`]: SECRET,
    }),
    request: () => ({ redirectChain: () => [{}, {}] }),
    securityDetails: () => ({ issuer: SECRET }),
    fromServiceWorker: () => false,
    fromCache: () => true,
    ...overrides,
  } as unknown as HTTPResponse;
}

describe('Bounded navigation failure diagnostics', () => {
  it('describes a resolved 403 without retaining response contents or identity', () => {
    const h = harness();
    const observer = observeNavigationFailure(
      h.asPage,
      { stage: 'metadata', galleryId: '123' },
      h.log,
    );
    const result = response();
    observer.httpFailure(result, 403);
    observer.dispose();
    expect(h.log).toHaveBeenCalledWith({
      event: 'behance_navigation_failure',
      stage: 'metadata',
      outcome: 'http_response',
      status: 403,
      exceptionClass: null,
      networkCode: null,
      headerNames: ['cf-ray', 'server'],
      serverKind: 'other',
      finalHostExpected: true,
      galleryIdMatchesExpected: true,
      redirectCount: 2,
      tlsDetailsPresent: true,
      fromServiceWorker: false,
      fromCache: true,
    });
    expect(JSON.stringify(h.log.mock.calls)).not.toContain(SECRET);
    expect(JSON.stringify(h.log.mock.calls)).not.toContain(URL);
    expect(h.page.listenerCount('requestfailed')).toBe(0);
  });

  it('distinguishes a rejected tunnel navigation from an HTTP response', () => {
    const h = harness();
    const observer = observeNavigationFailure(
      h.asPage,
      { stage: 'session' },
      h.log,
    );
    h.page.emit(
      'requestfailed',
      h.request('net::ERR_TUNNEL_CONNECTION_FAILED'),
    );
    observer.exception(
      new Error(`net::ERR_TUNNEL_CONNECTION_FAILED at ${URL}`),
    );
    observer.dispose();
    expect(h.log).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: 'navigation_exception',
        stage: 'session',
        status: null,
        exceptionClass: 'Error',
        networkCode: 'net::ERR_TUNNEL_CONNECTION_FAILED',
        headerNames: [],
        serverKind: null,
        finalHostExpected: null,
        galleryIdMatchesExpected: null,
      }),
    );
    expect(JSON.stringify(h.log.mock.calls)).not.toContain(SECRET);
  });

  it.each([{ navigation: false }, { iframe: true }])(
    'ignores resource and iframe failures: %j',
    (options) => {
      const h = harness();
      const observer = observeNavigationFailure(
        h.asPage,
        { stage: 'metadata' },
        h.log,
      );
      h.page.emit(
        'requestfailed',
        h.request('net::ERR_TUNNEL_CONNECTION_FAILED', options),
      );
      observer.exception(new TypeError(SECRET));
      observer.dispose();
      expect(h.log).toHaveBeenCalledWith(
        expect.objectContaining({
          networkCode: 'UNKNOWN_NETWORK_FAILURE',
          exceptionClass: 'TypeError',
        }),
      );
    },
  );

  it('maps arbitrary names and failure text to fixed enums', () => {
    const h = harness();
    const observer = observeNavigationFailure(
      h.asPage,
      { stage: 'metadata' },
      h.log,
    );
    h.page.emit('requestfailed', h.request(`net::ERR_FAILED_${SECRET}`));
    observer.exception({ name: SECRET, message: URL, cookie: SECRET });
    observer.dispose();
    expect(h.log).toHaveBeenCalledWith(
      expect.objectContaining({
        networkCode: 'UNKNOWN_NETWORK_FAILURE',
        exceptionClass: 'UnknownError',
      }),
    );
    expect(JSON.stringify(h.log.mock.calls)).not.toContain(SECRET);
  });

  it('classifies a known exception when CDP emits no requestfailed event', () => {
    const h = harness();
    const observer = observeNavigationFailure(
      h.asPage,
      { stage: 'session' },
      h.log,
    );
    observer.exception({
      name: 'ProtocolError',
      message: `net::ERR_CONNECTION_RESET at ${URL}`,
    });
    observer.dispose();
    expect(h.log).toHaveBeenCalledWith(
      expect.objectContaining({
        exceptionClass: 'ProtocolError',
        networkCode: 'net::ERR_CONNECTION_RESET',
      }),
    );
    expect(JSON.stringify(h.log.mock.calls)).not.toContain(SECRET);
  });

  it('reads only server into an enum, without accessing any other header values or bodies', () => {
    const h = harness();
    const observer = observeNavigationFailure(
      h.asPage,
      { stage: 'session' },
      h.log,
    );
    const value = jest.fn(() => {
      throw new Error(SECRET);
    });
    const server = jest.fn(() => 'AkamaiGHost');
    const headers = Object.defineProperties(
      {},
      {
        server: { get: server },
        'set-cookie': { get: value },
        authorization: { get: value },
        'cf-ray': { get: value },
        'server-timing': { get: value },
        'akamai-grn': { get: value },
        'x-akamai-transformed': { get: value },
        'x-amz-cf-id': { get: value },
        'x-fastly-request-id': { get: value },
      },
    );
    observer.httpFailure(
      response({
        headers: () => headers,
        text: value,
        json: value,
      }),
      403,
    );
    observer.dispose();
    expect(server).toHaveBeenCalledTimes(1);
    expect(value).not.toHaveBeenCalled();
    expect(h.log.mock.calls[0][0].serverKind).toBe('akamai');
    expect(h.log.mock.calls[0][0].headerNames).toEqual([
      'akamai-grn',
      'cf-ray',
      'server',
      'server-timing',
      'x-akamai-transformed',
      'x-amz-cf-id',
      'x-fastly-request-id',
    ]);
  });

  it.each([
    ['AkamaiGHost', 'akamai'],
    ['AkamaiNetStorage', 'akamai'],
    ['akamai', 'akamai'],
    ['CloudFlare', 'cloudflare'],
    ['cloudflare-nginx', 'cloudflare'],
    ['Fastly', 'fastly'],
    ['CloudFront', 'cloudfront'],
    ['nginx/1.26.3', 'nginx'],
    ['nginx/' + SECRET, 'nginx'],
    ['envoy', 'envoy'],
    ['', 'other'],
    [SECRET, 'other'],
    ['not-nginx', 'other'],
    ['nginx' + ' '.repeat(251), 'nginx'],
    ['nginx' + ' '.repeat(252), 'other'],
    ['cloudflare/' + SECRET.repeat(100), 'other'],
  ])(
    'classifies the server header case %#: output is only a fixed enum',
    (value, expected) => {
      const h = harness();
      const observer = observeNavigationFailure(
        h.asPage,
        { stage: 'metadata' },
        h.log,
      );
      observer.httpFailure(
        response({ headers: () => ({ server: value }) }),
        403,
      );
      observer.dispose();
      expect(h.log.mock.calls[0][0].serverKind).toBe(expected);
      expect(JSON.stringify(h.log.mock.calls)).not.toContain(SECRET);
    },
  );

  it('distinguishes missing server, unknown nonstring values and an unreadable getter', () => {
    const h = harness();
    const observer = observeNavigationFailure(
      h.asPage,
      { stage: 'metadata' },
      h.log,
    );
    const cases = [
      [{}, 'absent'],
      [{ server: { private: SECRET } }, 'other'],
      [
        Object.defineProperty({}, 'server', {
          get: () => {
            throw new Error(SECRET);
          },
        }),
        null,
      ],
    ] as const;
    for (const [headers, expected] of cases) {
      observer.httpFailure(
        response({
          headers: () => headers as unknown as Record<string, string>,
        }),
        403,
      );
      expect(h.log.mock.calls.at(-1)?.[0].serverKind).toBe(expected);
    }
    observer.dispose();
    expect(JSON.stringify(h.log.mock.calls)).not.toContain(SECRET);
  });

  it('bounds redirects and reports mismatched destinations without logging them', () => {
    const h = harness();
    const observer = observeNavigationFailure(
      h.asPage,
      { stage: 'metadata', galleryId: '123' },
      h.log,
    );
    observer.httpFailure(
      response({
        url: () => `https://${SECRET.replace('@', '-')}.invalid/gallery/456`,
        request: () =>
          ({
            redirectChain: () => Array.from({ length: 30 }, () => ({})),
          }) as unknown as HTTPRequest,
      }),
      403,
    );
    observer.dispose();
    expect(h.log).toHaveBeenCalledWith(
      expect.objectContaining({
        finalHostExpected: false,
        galleryIdMatchesExpected: false,
        redirectCount: 20,
      }),
    );
    expect(JSON.stringify(h.log.mock.calls)).not.toContain(SECRET);
  });

  it('tolerates diagnostic getters, request inspection and logging failures', () => {
    const h = harness();
    const throwSecret = () => {
      throw new Error(SECRET);
    };
    const observer = observeNavigationFailure(
      h.asPage,
      { stage: 'session' },
      h.log,
    );
    h.page.emit('requestfailed', { isNavigationRequest: throwSecret });
    const unavailable = response({
      headers: throwSecret,
      url: throwSecret,
      request: throwSecret,
      securityDetails: throwSecret,
      fromServiceWorker: throwSecret,
      fromCache: throwSecret,
    });
    expect(() => observer.httpFailure(unavailable, 999)).not.toThrow();
    const descriptor = h.log.mock.calls[0][0];
    expect(descriptor).toMatchObject({
      status: null,
      headerNames: [],
      serverKind: null,
      finalHostExpected: null,
      galleryIdMatchesExpected: null,
      redirectCount: null,
      tlsDetailsPresent: null,
      fromServiceWorker: null,
      fromCache: null,
    });
    h.log.mockImplementation(throwSecret);
    expect(() =>
      observer.exception(
        Object.defineProperty({}, 'name', { get: throwSecret }),
      ),
    ).not.toThrow();
    observer.dispose();
    expect(h.page.listenerCount('requestfailed')).toBe(0);
  });

  it('does not trust nonboolean cache values and describes a missing response separately', () => {
    const h = harness();
    const observer = observeNavigationFailure(
      h.asPage,
      { stage: 'session' },
      h.log,
    );
    observer.httpFailure(
      response({
        fromCache: () => SECRET as unknown as boolean,
        fromServiceWorker: () => SECRET as unknown as boolean,
      }),
      403,
    );
    expect(h.log.mock.calls[0][0].fromCache).toBeNull();
    expect(h.log.mock.calls[0][0].fromServiceWorker).toBeNull();
    observer.httpFailure(null, null);
    observer.dispose();
    expect(h.log.mock.calls[1][0]).toMatchObject({
      outcome: 'no_response',
      status: null,
      headerNames: [],
    });
    expect(JSON.stringify(h.log.mock.calls)).not.toContain(SECRET);
  });
});

type NavigationService = {
  openSearchPage(page: Page): Promise<void>;
  fetchProjectStats(
    page: Page,
    id: string,
    token?: string,
    url?: string,
  ): Promise<unknown>;
};

describe('Diagnostics through existing metadata and session helpers', () => {
  let service: NavigationService;
  let warn: jest.SpyInstance<void, [unknown, ...unknown[]]>;
  beforeEach(() => {
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    service = new ScraperService(
      {} as PrismaService,
      new ConfigService(),
      {} as Queue,
    ) as unknown as NavigationService;
  });
  afterEach(() => jest.restoreAllMocks());

  const invoke = (
    service: NavigationService,
    stage: 'metadata' | 'session',
    page: Page,
  ) =>
    stage === 'metadata'
      ? service.fetchProjectStats(page, '123', undefined, URL)
      : service.openSearchPage(page);

  it.each(['metadata', 'session'] as const)(
    'preserves %s HTTP403 classification with one goto and removes its listener',
    async (stage) => {
      const h = harness();
      h.page.goto.mockResolvedValue(response());
      await expect(invoke(service, stage, h.asPage)).rejects.toMatchObject({
        stage,
        status: 403,
        reasonCode: 'HTTP_DENIED',
        terminal: true,
      });
      expect(JSON.parse(warn.mock.calls[0][0] as string)).toMatchObject({
        stage,
        outcome: 'http_response',
        status: 403,
      });
      expect(warn.mock.calls[0][0]).not.toMatch(/[\r\n]/);
      expect(h.page.goto).toHaveBeenCalledTimes(1);
      expect(h.page.evaluate).not.toHaveBeenCalled();
      expect(h.page.waitForSelector).not.toHaveBeenCalled();
      expect(h.page.listenerCount('requestfailed')).toBe(0);
    },
  );

  it.each(['metadata', 'session'] as const)(
    'preserves %s network classification and cleans up after an exception',
    async (stage) => {
      const h = harness();
      h.page.goto.mockImplementation(() => {
        h.page.emit(
          'requestfailed',
          h.request('net::ERR_TUNNEL_CONNECTION_FAILED'),
        );
        return Promise.reject(
          new Error(`net::ERR_TUNNEL_CONNECTION_FAILED at ${URL}`),
        );
      });
      await expect(invoke(service, stage, h.asPage)).rejects.toMatchObject({
        stage,
        status: null,
        reasonCode: 'NETWORK_ERROR',
        terminal: false,
      });
      expect(JSON.parse(warn.mock.calls[0][0] as string)).toMatchObject({
        stage,
        outcome: 'navigation_exception',
        status: null,
        networkCode: 'net::ERR_TUNNEL_CONNECTION_FAILED',
      });
      expect(h.page.goto).toHaveBeenCalledTimes(1);
      expect(h.page.listenerCount('requestfailed')).toBe(0);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(SECRET);
    },
  );

  it('cleans up successful navigation before later metadata processing without a diagnostic', async () => {
    const h = harness();
    h.page.goto.mockResolvedValue(
      response({ status: () => 200, ok: () => true }),
    );
    await expect(service.openSearchPage(h.asPage)).resolves.toBeUndefined();
    h.page.waitForSelector.mockImplementation(() => {
      expect(h.page.listenerCount('requestfailed')).toBe(0);
      return Promise.reject(new Error(SECRET));
    });
    await expect(
      service.fetchProjectStats(h.asPage, '123', undefined, URL),
    ).rejects.toMatchObject({
      stage: 'metadata',
      status: 200,
      reasonCode: 'INVALID_PROJECT_METADATA',
    });
    expect(warn).not.toHaveBeenCalled();
    expect(h.page.goto).toHaveBeenCalledTimes(2);
    expect(h.page.listenerCount('requestfailed')).toBe(0);
  });

  it('keeps the original terminal failure if the diagnostic logger throws', async () => {
    const h = harness();
    h.page.goto.mockResolvedValue(response());
    warn.mockImplementation(() => {
      throw new Error(SECRET);
    });
    await expect(service.openSearchPage(h.asPage)).rejects.toMatchObject({
      stage: 'session',
      status: 403,
      reasonCode: 'HTTP_DENIED',
      terminal: true,
    });
    expect(h.page.goto).toHaveBeenCalledTimes(1);
    expect(h.page.listenerCount('requestfailed')).toBe(0);
  });

  it.each(['metadata', 'session'] as const)(
    'removes its listener when %s navigation returns no response',
    async (stage) => {
      const h = harness();
      h.page.goto.mockResolvedValue(null);
      await expect(invoke(service, stage, h.asPage)).rejects.toMatchObject({
        stage,
        status: null,
        reasonCode: 'HTTP_ERROR',
        terminal: false,
      });
      expect(JSON.parse(warn.mock.calls[0][0] as string)).toMatchObject({
        outcome: 'no_response',
        status: null,
      });
      expect(h.page.goto).toHaveBeenCalledTimes(1);
      expect(h.page.listenerCount('requestfailed')).toBe(0);
    },
  );
});
