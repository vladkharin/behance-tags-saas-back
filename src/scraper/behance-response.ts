import { normalizeTags } from './tag-normalization';

export type BehanceStage = 'session' | 'metadata' | 'search';
export type BehanceReason =
  | 'HTTP_DENIED'
  | 'HTTP_ERROR'
  | 'NETWORK_ERROR'
  | 'INVALID_JSON'
  | 'INVALID_GRAPHQL_RESPONSE'
  | 'INVALID_GRAPHQL_ERRORS'
  | 'GRAPHQL_ERROR'
  | 'INVALID_PROJECT_METADATA'
  | 'INVALID_SEARCH_RESULTS'
  | 'MISSING_SESSION';

export class BehanceProviderError extends Error {
  constructor(
    readonly stage: BehanceStage,
    readonly status: number | null,
    readonly reasonCode: BehanceReason,
  ) {
    // Only fixed classifications and a numeric status may leave the provider boundary.
    super(
      `Behance stage=${stage} HTTP ${status ?? 'unknown'} reason=${reasonCode}`,
    );
    this.name = 'BehanceProviderError';
  }

  get terminal(): boolean {
    return this.status !== null && [401, 403, 429].includes(this.status);
  }
}

export function httpFailure(stage: BehanceStage, status: number | null) {
  return new BehanceProviderError(
    stage,
    status,
    status !== null && [401, 403, 429].includes(status)
      ? 'HTTP_DENIED'
      : 'HTTP_ERROR',
  );
}

export function providerUserError(error: unknown, fallback: string): string {
  if (!(error instanceof BehanceProviderError)) return fallback;
  const stages: Record<BehanceStage, string> = {
    session: 'при открытии поиска',
    metadata: 'при получении данных проекта',
    search: 'при проверке позиций',
  };
  const reasons: Record<BehanceReason, string> = {
    HTTP_DENIED:
      error.status === 429
        ? 'Behance ограничил частоту запросов'
        : 'Behance ограничил доступ',
    HTTP_ERROR: 'Behance не предоставил данные',
    NETWORK_ERROR: 'не удалось получить ответ Behance',
    INVALID_JSON: 'Behance вернул ответ в неподдерживаемом формате',
    INVALID_GRAPHQL_RESPONSE: 'Behance не предоставил корректный ответ',
    INVALID_GRAPHQL_ERRORS: 'Behance не предоставил корректный ответ',
    GRAPHQL_ERROR: 'Behance не предоставил корректный ответ',
    INVALID_PROJECT_METADATA:
      'Behance не предоставил корректные данные проекта',
    INVALID_SEARCH_RESULTS:
      'Behance не предоставил корректные результаты поиска',
    MISSING_SESSION: 'не удалось подготовить доступ к поиску Behance',
  };
  const status =
    error.status !== null && (error.status < 200 || error.status >= 300)
      ? ` (HTTP ${error.status})`
      : '';
  return `Ошибка ${stages[error.stage]}: ${reasons[error.reasonCode]}${status}. Проверки не списаны.${error.terminal ? ' Автоматические повторы этой задачи остановлены.' : ''}`;
}

export type BehanceTransportResult = {
  status: number | null;
  failure?: 'HTTP_ERROR' | 'NETWORK_ERROR' | 'INVALID_JSON';
  retryAfterMs?: number;
  payload?: unknown;
};

// Puppeteer serializes this function into the browser: keep it self-contained.
export async function requestBehanceGraphql(input: {
  query: string;
  variables: Record<string, string>;
  token: string;
}): Promise<BehanceTransportResult> {
  try {
    const response = await fetch('https://www.behance.net/v3/graphql', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-adobe-app': 'behance',
        'x-bcp': input.token,
        'x-requested-with': 'XMLHttpRequest',
      },
      body: JSON.stringify({ query: input.query, variables: input.variables }),
      signal: AbortSignal.timeout(20000),
    });
    // Do not parse denial/challenge/error bodies, and never return their contents.
    if (!response.ok) {
      const result: BehanceTransportResult = {
        status: response.status,
        failure: 'HTTP_ERROR',
      };
      if (response.status === 403 || response.status === 429) {
        try {
          // Runs inside Chromium. Only pass a normalized duration to Node.
          const text = response.headers.get('retry-after')?.trim() ?? '';
          if (text && text.length <= 64) {
            const time = Date.parse(text);
            const ms = /^\d+$/.test(text)
              ? Number(text) * 1000
              : Number.isFinite(time) && new Date(time).toUTCString() === text
                ? time - Date.now()
                : 0;
            if (Number.isSafeInteger(ms) && ms > 0) result.retryAfterMs = ms;
          }
        } catch {
          /* Missing headers must not mask a denial. */
        }
      }
      return result;
    }
    try {
      return { status: response.status, payload: await response.json() };
    } catch {
      return { status: response.status, failure: 'INVALID_JSON' };
    }
  } catch {
    return { status: null, failure: 'NETWORK_ERROR' };
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function graphqlData(result: BehanceTransportResult, stage: BehanceStage) {
  if (result.failure === 'NETWORK_ERROR') {
    throw new BehanceProviderError(stage, null, 'NETWORK_ERROR');
  }
  if (result.status === null || result.status < 200 || result.status >= 300) {
    throw httpFailure(stage, result.status);
  }
  if (result.failure === 'INVALID_JSON') {
    throw new BehanceProviderError(stage, result.status, 'INVALID_JSON');
  }
  const json = result.payload;
  if (!record(json)) {
    throw new BehanceProviderError(
      stage,
      result.status,
      'INVALID_GRAPHQL_RESPONSE',
    );
  }
  if ('errors' in json) {
    if (
      !Array.isArray(json.errors) ||
      json.errors.some(
        (error) => !record(error) || typeof error.message !== 'string',
      )
    ) {
      throw new BehanceProviderError(
        stage,
        result.status,
        'INVALID_GRAPHQL_ERRORS',
      );
    }
    if (json.errors.length) {
      throw new BehanceProviderError(stage, result.status, 'GRAPHQL_ERROR');
    }
  }
  if (!record(json.data)) {
    throw new BehanceProviderError(
      stage,
      result.status,
      'INVALID_GRAPHQL_RESPONSE',
    );
  }
  return json.data;
}

type ProjectStats = Partial<
  Record<'views' | 'appreciations' | 'comments', { all: number }>
>;
export type BehanceProjectMetadata = {
  id: string;
  name: string;
  tags: Array<{ title: string }>;
  stats: ProjectStats;
};

export function projectMetadata(
  result: BehanceTransportResult,
  expectedId: string,
): BehanceProjectMetadata {
  const project = graphqlData(result, 'metadata').project;
  const invalid = () =>
    new BehanceProviderError(
      'metadata',
      result.status,
      'INVALID_PROJECT_METADATA',
    );
  if (
    !record(project) ||
    !['string', 'number'].includes(typeof project.id) ||
    !/^\d+$/.test(String(project.id)) ||
    String(project.id) !== expectedId ||
    typeof project.name !== 'string' ||
    !project.name.trim() ||
    !Array.isArray(project.tags) ||
    project.tags.some(
      (tag) =>
        !record(tag) ||
        typeof tag.title !== 'string' ||
        normalizeTags([tag.title]).length !== 1,
    )
  ) {
    throw invalid();
  }
  const stats: ProjectStats = {};
  if (project.stats !== undefined && project.stats !== null) {
    if (!record(project.stats)) throw invalid();
    for (const key of ['views', 'appreciations', 'comments'] as const) {
      const metric = project.stats[key];
      if (metric === undefined || metric === null) continue;
      if (!record(metric)) throw invalid();
      const count = metric.all;
      if (count === undefined || count === null) continue;
      if (
        typeof count !== 'number' ||
        !Number.isInteger(count) ||
        count < 0 ||
        count > 2147483647
      )
        throw invalid();
      stats[key] = { all: count };
    }
  }
  return {
    id: String(project.id),
    name: project.name.trim(),
    tags: (project.tags as Array<{ title: string }>).map(({ title }) => ({
      title,
    })),
    stats,
  };
}

export function searchProjectIds(result: BehanceTransportResult): string[] {
  const search = graphqlData(result, 'search').search;
  if (
    !record(search) ||
    !Array.isArray(search.nodes) ||
    search.nodes.some(
      (node) =>
        !record(node) ||
        !['string', 'number'].includes(typeof node.id) ||
        !/^\d+$/.test(String(node.id)),
    )
  ) {
    throw new BehanceProviderError(
      'search',
      result.status,
      'INVALID_SEARCH_RESULTS',
    );
  }
  return (search.nodes as Array<{ id: string | number }>)
    .slice(0, 100)
    .map((node) => String(node.id));
}
