// Read-only positive control using the production scanner helpers.
// Never creates a Nest app, DB client, queue job or customer notification.
// Run only in a separate resource-limited container; proxy env stays in memory.
const { ConfigService } = require('@nestjs/config');
const { readFileSync } = require('node:fs');
const { ScraperService } = require('../dist/src/scraper/scraper.service');
const unavailable = new Proxy(
  {},
  {
    get() {
      throw new Error('Smoke test must not access the database or queue');
    },
  },
);
const diagnostic = process.argv.includes('--diagnostic');
function metadataTarget() {
  const flag = '--metadata-project-url';
  const at = process.argv.indexOf(flag);
  if (at < 0 || process.argv.filter((value) => value === flag).length !== 1) {
    throw new Error(
      'Provide exactly one --metadata-project-url with a full public Behance gallery URL',
    );
  }
  try {
    const url = new URL(process.argv[at + 1]);
    const id = url.pathname.match(/^\/gallery\/(\d+)\/[^/]+\/?$/)?.[1];
    if (
      url.protocol !== 'https:' ||
      !['behance.net', 'www.behance.net'].includes(url.hostname) ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !id
    )
      throw new Error();
    return { url: url.href, id };
  } catch {
    throw new Error(
      'Metadata control requires a full HTTPS Behance gallery URL with its public slug',
    );
  }
}
const phase = (name, details = {}) =>
  console.error(
    JSON.stringify({
      phase: name,
      at: new Date().toISOString(),
      ...details,
    }),
  );
function resources() {
  const values = {};
  for (const key of [
    'memory.current',
    'memory.peak',
    'memory.events',
    'memory.swap.current',
    'pids.current',
    'pids.events',
    'cpu.stat',
  ]) {
    try {
      values[key] = readFileSync('/sys/fs/cgroup/' + key, 'utf8').trim();
    } catch {
      /* Optional outside a Linux cgroup. */
    }
  }
  phase('resource-counters', { values });
  return values;
}
function assertNoOom(values) {
  if (/^(?:oom|oom_kill) [1-9]\d*$/m.test(values['memory.events'] || '')) {
    throw new Error(
      'Isolated smoke container ran out of memory; scanner health is not proven',
    );
  }
}
async function attempt(metadataControl) {
  const service = new ScraperService(
    unavailable,
    new ConfigService(),
    unavailable,
  );
  let instance;
  try {
    phase('browser-start');
    instance = await service.initBrowser();
    phase('browser-ready');
    if (diagnostic) {
      phase(
        'pre-navigation-js',
        await instance.page.evaluate(() => ({ basic: true })),
      );
      instance.page.on('response', (response) => {
        if (new URL(response.url()).pathname === '/v3/graphql') {
          phase('graphql-response', { status: response.status() });
        }
      });
      instance.page.on('requestfailed', (request) => {
        if (new URL(request.url()).pathname === '/v3/graphql') {
          phase('graphql-network-failure', {
            reason:
              request.failure()?.errorText?.match(/^net::[A-Z_0-9]+$/)?.[0] ||
              'network-failure',
          });
        }
      });
    }
    resources();
    await service.openSearchPage(instance.page);
    phase('public-search-loaded');
    await new Promise((resolve) => setTimeout(resolve, 3000));
    assertNoOom(resources());
    if (diagnostic) {
      phase(
        'post-navigation-js',
        await instance.page.evaluate(() => ({
          basic: true,
          visibility: document.visibilityState,
          readyState: document.readyState,
        })),
      );
    }
    const cookies = await instance.page.cookies();
    const token = cookies.find((cookie) => cookie.name === 'bcp')?.value;
    if (!token)
      throw new Error(
        'Behance session token was not issued (possible challenge)',
      );
    const ids = await service.searchProjectIds(
      instance.page,
      'branding',
      token,
    );
    if (!ids.length)
      throw new Error('Positive-control search returned no projects');
    phase('search-results-loaded');
    const controlId = ids[0];
    const repeatedIds = await service.searchProjectIds(
      instance.page,
      'branding',
      token,
    );
    const rank = repeatedIds.indexOf(controlId) + 1;
    if (rank < 1 || rank > 100)
      throw new Error(
        'Positive-control project was not found on a repeated search',
      );
    phase('repeated-search-loaded');
    const project = await service.fetchProjectStats(
      instance.page,
      metadataControl.id,
      undefined,
      metadataControl.url,
    );
    if (
      String(project.id) !== metadataControl.id ||
      !project.name ||
      !Array.isArray(project.tags)
    ) {
      throw new Error('Positive-control metadata is incomplete');
    }
    assertNoOom(resources());
    console.log(
      JSON.stringify({
        passed: true,
        checkedAt: new Date().toISOString(),
        evaluationMode: 'production-scanner-helpers',
        query: 'branding',
        searchResults: ids.length,
        repeatedSearchResults: repeatedIds.length,
        positiveControlRank: rank,
        projectIdentityMatches: String(project.id) === metadataControl.id,
        metadataProjectId: metadataControl.id,
        metadataSource: 'public-gallery',
        metadataLoaded: true,
        proxyConfigured: Boolean(
          process.env.PROXY_HOST && process.env.PROXY_PORT,
        ),
        databaseAccess: false,
        queuedJobs: false,
      }),
    );
  } finally {
    resources();
    if (instance?.browser) await service.closeBrowser(instance.browser);
  }
}
const watchdog = setTimeout(() => {
  console.error(
    JSON.stringify({
      passed: false,
      reason: 'Scanner smoke test exceeded 120 seconds',
    }),
  );
  process.exit(1); // The disposable container removes all its child processes.
}, 120000);
async function main() {
  const metadataControl = metadataTarget();
  for (let count = 1; count <= 3; count++) {
    try {
      await attempt(metadataControl);
      return;
    } catch (error) {
      console.error(JSON.stringify({ attempt: count, reason: error.message }));
      if (error.terminal || count === 3) throw error;
    }
  }
}
main()
  .catch((error) => {
    console.error(JSON.stringify({ passed: false, reason: error.message }));
    process.exitCode = 1;
  })
  .finally(() => clearTimeout(watchdog));
