import {
  BehanceProviderError,
  projectMetadata,
  providerUserError,
  requestBehanceGraphql,
  searchProjectIds,
} from './behance-response';
import { runInNewContext } from 'node:vm';

const validProject = () => ({
  id: '123',
  name: 'Public case',
  tags: [{ title: 'UI UX' }],
});
const metadata = (project: unknown, extra: Record<string, unknown> = {}) => ({
  status: 200,
  payload: { data: { project }, ...extra },
});
const input = {
  query: 'fixed-query',
  variables: { projectId: '123' },
  token: 'private-test-token',
};

describe('Behance provider response validation', () => {
  afterEach(() => jest.restoreAllMocks());

  it('can serialize the request callback into an isolated browser context without Node module bindings', async () => {
    const fetch = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: { project: validProject() } }), {
        status: 200,
      }),
    );
    const browserRequest = runInNewContext(
      `(${requestBehanceGraphql.toString()})`,
      { fetch, AbortSignal },
    ) as typeof requestBehanceGraphql;
    const result = await browserRequest(input);
    expect(projectMetadata(result, '123').id).toBe('123');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403, 429, 503])(
    'checks HTTP %s before attempting to parse any body',
    async (status) => {
      const json = jest
        .fn()
        .mockRejectedValue(new Error('private challenge body'));
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue({ ok: false, status, json } as unknown as Response);
      const result = await requestBehanceGraphql(input);
      expect(json).not.toHaveBeenCalled();
      expect(result).toEqual({ status, failure: 'HTTP_ERROR' });
      try {
        projectMetadata(result, '123');
        throw new Error('Expected provider failure');
      } catch (error) {
        expect(error).toBeInstanceOf(BehanceProviderError);
        const failure = error as BehanceProviderError;
        expect(failure.stage).toBe('metadata');
        expect(failure.status).toBe(status);
        expect(failure.reasonCode).toBe(
          status === 503 ? 'HTTP_ERROR' : 'HTTP_DENIED',
        );
        expect(failure.terminal).toBe(status !== 503);
        expect(failure.message).not.toMatch(/private|token|challenge/);
      }
    },
  );

  it('classifies invalid JSON without including a body or parse exception', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        new Response('<html>private challenge</html>', { status: 200 }),
      );
    const result = await requestBehanceGraphql(input);
    expect(result).toEqual({ status: 200, failure: 'INVALID_JSON' });
    expect(() => projectMetadata(result, '123')).toThrow(
      'stage=metadata HTTP 200 reason=INVALID_JSON',
    );
  });

  it('does not carry network exception details or credentials across the boundary', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockRejectedValue(
        new Error('https://user:password@proxy.invalid/private-test-token'),
      );
    const result = await requestBehanceGraphql(input);
    expect(result).toEqual({ status: null, failure: 'NETWORK_ERROR' });
    expect(() => projectMetadata(result, '123')).toThrow(
      'stage=metadata HTTP unknown reason=NETWORK_ERROR',
    );
  });

  it.each([
    null,
    { ...validProject(), id: '456' },
    { ...validProject(), id: {} },
    { ...validProject(), name: '   ' },
    { id: '123', name: 'Public case' },
    { ...validProject(), tags: null },
    { ...validProject(), tags: ['UI UX'] },
    { ...validProject(), tags: [null] },
    { ...validProject(), tags: [{ title: false }] },
    { ...validProject(), tags: [{ title: '#' }] },
  ])(
    'rejects invalid project identity, name or native tag shape: %j',
    (project) => {
      expect(() => projectMetadata(metadata(project), '123')).toThrow(
        'reason=INVALID_PROJECT_METADATA',
      );
    },
  );

  it.each([null, {}, 'denied', [null], [{}]])(
    'rejects malformed GraphQL errors even beside valid data: %j',
    (errors) => {
      expect(() =>
        projectMetadata(metadata(validProject(), { errors }), '123'),
      ).toThrow('reason=INVALID_GRAPHQL_ERRORS');
      expect(() =>
        searchProjectIds({
          status: 200,
          payload: { data: { search: { nodes: [] } }, errors },
        }),
      ).toThrow('reason=INVALID_GRAPHQL_ERRORS');
    },
  );

  it('rejects a real GraphQL error without exposing its message, including partial data', () => {
    const result = metadata(validProject(), {
      errors: [
        { message: 'private provider detail', path: ['project', 'stats'] },
      ],
    });
    expect(() => projectMetadata(result, '123')).toThrow(
      'reason=GRAPHQL_ERROR',
    );
    expect(() => projectMetadata(result, '123')).not.toThrow(
      'private provider detail',
    );
  });

  it.each([null, [], 'html', {}])(
    'rejects an invalid GraphQL envelope: %j',
    (payload) => {
      expect(() => projectMetadata({ status: 200, payload }, '123')).toThrow(
        'reason=INVALID_GRAPHQL_RESPONSE',
      );
    },
  );

  it('keeps absent optional statistics absent and accepts real zero values', () => {
    expect(projectMetadata(metadata(validProject()), '123')).toEqual({
      ...validProject(),
      stats: {},
    });
    expect(
      projectMetadata(
        metadata({
          ...validProject(),
          stats: { views: { all: 0 }, appreciations: null, comments: {} },
        }),
        '123',
      ).stats,
    ).toEqual({ views: { all: 0 } });
  });

  it.each(['100', -1, 0.5, 2147483648])(
    'does not persist malformed statistics: %j',
    (all) => {
      expect(() =>
        projectMetadata(
          metadata({ ...validProject(), stats: { views: { all } } }),
          '123',
        ),
      ).toThrow('reason=INVALID_PROJECT_METADATA');
    },
  );

  it('allows a verified genuinely empty native-tag array and search result', () => {
    expect(
      projectMetadata(metadata({ ...validProject(), tags: [] }), '123').tags,
    ).toEqual([]);
    expect(
      searchProjectIds({
        status: 200,
        payload: { data: { search: { nodes: [] } }, errors: [] },
      }),
    ).toEqual([]);
  });

  it('shows a Russian no-charge message without internal diagnostic enums', () => {
    expect(
      providerUserError(
        new BehanceProviderError('search', 403, 'HTTP_DENIED'),
        'fallback',
      ),
    ).toBe(
      'Ошибка при проверке позиций: Behance ограничил доступ (HTTP 403). Проверки не списаны. Автоматические повторы этой задачи остановлены.',
    );
    expect(providerUserError(new Error('private secret'), 'fallback')).toBe(
      'fallback',
    );
  });

  it.each(['session', 'metadata', 'search'] as const)(
    'keeps %s diagnostics in logs only',
    (stage) => {
      const error = new BehanceProviderError(stage, 403, 'HTTP_DENIED');
      const message = providerUserError(error, 'fallback');
      expect(message).toContain('HTTP 403');
      expect(message).toContain('Проверки не списаны');
      expect(message).not.toMatch(
        /stage=|reason=|HTTP_DENIED|session|metadata|search/,
      );
      expect(error.message).toContain(`stage=${stage}`);
      expect(error.message).toContain('reason=HTTP_DENIED');
    },
  );
});
