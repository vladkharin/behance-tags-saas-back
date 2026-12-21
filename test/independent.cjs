const assert = require('node:assert/strict');
const { PrismaClient } = require('@prisma/client');
const { ScraperService } = require('../dist/src/scraper/scraper.service');
const { ScraperProcessor } = require('../dist/src/scraper/scraper.processor');
const { Queue, Worker } = require('bullmq');

const socket = new URL(process.env.DATABASE_URL).searchParams.get('host');
assert.equal(process.env.QA_SOCKET, socket + '/kv.sock');
assert.match(socket, /^\/tmp\/beranked-qa\.[A-Za-z0-9]{6}$/);
const db = new PrismaClient();
const opts = { connection: { path: process.env.QA_SOCKET } };
const queue = new Queue('test', opts);
const service = new ScraperService(db, {}, queue);
const processor = new ScraperProcessor(service);
const worker = new Worker('test', (job) => processor.process(job), {
  ...opts,
  concurrency: 3,
});
worker.on('failed', (_, err) => console.log('job error', err.message));
const wait = async (callback) => {
  for (let i = 0; i < 200; i++) {
    const res = await callback();
    if (res) return res;
    await new Promise((r) => setTimeout(r, 90));
  }
  throw Error('timeout');
};
let searches = 0;
let native = ['Branding', 'Coffee logo', 'Logo Design'];
Object.assign(service, {
  initBrowser: async () => ({
    page: { cookies: async () => [{ name: 'bcp', value: 'test' }] },
    browser: { close: async () => {} },
  }),
  openSearchPage: async () => {},
  fetchProjectStats: async (_, id) => ({
    id,
    name: 'Test case',
    tags: native.map((title) => ({ title })),
    stats: {},
  }),
  searchProjectIds: async () => {
    searches++;
    return ['124', '125'];
  },
});
(async () => {
  const old = await service.getSingleProjectAnalytics('old-p', 'old');
  assert.equal(old.activeProject.isCompetitor, false);
  assert.equal(old.activeProject.isScheduled, false);
  assert.equal(old.tagBalance, 17);
  assert.equal(old.tagsMatrix[0].currentRank, 11);
  assert.equal(await db.project.count(), 1);
  for (const id of ['a', 'b'])
    await db.user.create({
      data: {
        id,
        email: id + '@example.invalid',
        passwordHash: 'none',
        plan: 'PRO_STREAM',
        tagBalance: 9,
      },
    });
  const q = service.quotes,
    url = 'https://www.behance.net/gallery/124/Original';
  const quote = async (user, competitor, extra) => {
    const { id } = await q.start(user, url, [extra], competitor);
    const r = await wait(async () => {
      const v = await q.status(user, id);
      return v.state === 'pending' ? null : v;
    });
    assert.equal(r.state, 'ready');
    return r;
  };
  const [a, b, a2] = await Promise.all([
    quote('a', false, 'alpha'),
    quote('b', true, 'beta'),
    quote('a', false, 'alpha'),
  ]);
  assert.equal(a.cost, 4);
  assert.equal(b.cost, 4);
  assert.equal(b.scheduled, false);
  assert.equal(a.scheduled, true);
  await assert.rejects(q.confirm('a', b.id, 4));
  const result = await Promise.allSettled(
    [a, b, a2].map((r) => q.confirm(r.owner, r.id, 4)),
  );
  assert.equal(
    result.filter((r) => r.status === 'fulfilled').length,
    2,
    JSON.stringify(result),
  );
  const ready = async (userId) =>
    wait(async () => {
      const p = await db.project.findUniqueOrThrow({
        where: { userId_behanceId: { userId, behanceId: '124' } },
      });
      assert.notEqual(p.analysisStatus, 'FAILED', p.analysisError);
      return p.analysisStatus === 'IDLE' ? p : null;
    });
  const [A, B] = await Promise.all([ready('a'), ready('b')]);
  assert.notEqual(A.id, B.id);
  assert.equal(await db.project.count(), 3);
  for (const [p, keyword, other] of [
    [A, 'alpha', B],
    [B, 'beta', A],
  ]) {
    const report = await service.getSingleProjectAnalytics(p.id, p.userId);
    assert.equal(report.tagBalance, 5);
    assert.deepEqual(
      report.tagsMatrix.map((t) => t.tag).sort(),
      [keyword, ...native.map((t) => t.toLowerCase())].sort(),
    );
    assert.equal((await service.getUserProjects(p.userId)).length, 1);
    assert.equal(
      await db.tagPositionHistory.count({ where: { projectId: p.id } }),
      4,
    );
    for (const fn of [
      'getSingleProjectAnalytics',
      'getProjectAnalyticsHistory',
      'toggleSchedule',
      'setProjectLabel',
      'deleteProject',
      'removeTagFromProject',
    ])
      await assert.rejects(
        service[fn](p.id, other.userId, true),
        (e) => e.status === 404,
      );
  }
  assert.equal(old.activeProject.publicTagsAt, null);
  assert.deepEqual(A.publicTags, ['branding', 'coffee logo', 'logo design']);
  assert.ok(A.publicTagsAt instanceof Date);
  await assert.rejects(
    service.updateIdeas(A.id, 'b', 'save', ['other']),
    (e) => e.status === 404,
  );
  await Promise.all(
    ['Idea 1', 'Idea 2', '#Idea 1'].map((key) =>
      service.updateIdeas(A.id, 'a', 'save', [key]),
    ),
  );
  const afterSave = await service.getSingleProjectAnalytics(A.id, 'a');
  assert.deepEqual(afterSave.activeProject.savedIdeas, [
    { phrase: 'idea 1' },
    { phrase: 'idea 2' },
  ]);
  assert.equal(afterSave.tagBalance, 5);
  assert.equal(afterSave.tagsMatrix.length, 4);
  assert.equal(afterSave.activeProject.isScheduled, true);
  assert.deepEqual(afterSave.activeProject.updatedAt, A.updatedAt);
  assert.deepEqual(
    (await service.getSingleProjectAnalytics(B.id, 'b')).activeProject
      .savedIdeas,
    [],
  );
  await assert.rejects(
    service.updateIdeas(
      A.id,
      'a',
      'save',
      Array.from({ length: 500 }, (_, i) => 'more ' + i),
    ),
    (e) => e.status === 400,
  );
  assert.deepEqual(
    (await service.updateIdeas(A.id, 'a', 'remove', ['idea 2'])).savedIdeas,
    ['idea 1'],
  );
  assert.equal(B.isCompetitor, true);
  assert.equal(B.isScheduled, false);
  await service.toggleSchedule(A.id, 'a', false);
  await service.setProjectLabel(A.id, 'a', true);
  await service.removeTagFromProject(A.id, 'a', 'branding');
  const again = await quote('a', false, 'alpha');
  assert.equal(again.cost, 3);
  assert.equal(again.existing, true);
  assert.equal(again.isCompetitor, true);
  assert.equal(again.scheduled, false);
  await q.confirm('a', again.id, 3);
  await ready('a');
  assert.equal(
    (await service.getSingleProjectAnalytics(A.id, 'a')).tagBalance,
    2,
  );
  assert.equal(
    (await service.getSingleProjectAnalytics(B.id, 'b')).tagsMatrix.length,
    4,
  );
  await service.deleteProject(A.id, 'a');
  assert.equal(await db.project.count(), 2);
  assert.equal(
    await db.tagPositionHistory.count({ where: { projectId: B.id } }),
    4,
  );
  assert.equal(
    (await service.getSingleProjectAnalytics(B.id, 'b')).tagBalance,
    5,
  );
  assert.deepEqual(
    await service.getSingleProjectAnalytics('old-p', 'old'),
    old,
  );
  assert.equal(await db.projectIdea.count(), 0);
  assert.equal(searches, 11);
  // First import of a competing gallery with less credit than its native tags.
  const reduced = await quote('a', true, 'idea');
  assert.equal(reduced.canSelect, true);
  assert.equal(reduced.cost, 4);
  await q.confirm('a', reduced.id, 1, ['coffee logo']);
  const C = await ready('a');
  const current = await service.getSingleProjectAnalytics(C.id, 'a');
  assert.equal(current.tagBalance, 1);
  assert.equal(current.activeProject.isScheduled, false);
  assert.deepEqual(
    current.tagsMatrix.map((t) => t.tag),
    ['coffee logo'],
  );
  assert.equal(current.activeProject.publicTags.length, 3);
  assert.equal(
    await db.projectTag.count({ where: { projectId: C.id, isActive: false } }),
    2,
  );
  assert.equal(
    await db.tagPositionHistory.count({ where: { projectId: C.id } }),
    1,
  );
  const retry = await quote('a', true, 'coffee logo');
  assert.deepEqual(retry.phrases, ['coffee logo']);
  assert.equal(retry.cost, 1);
  assert.equal(retry.canSelect, false);
  assert.equal(searches, 12);
  assert.deepEqual(
    await service.getSingleProjectAnalytics('old-p', 'old'),
    old,
  );
  console.log(
    'PASS migration, replay, original data, two concurrent accounts + duplicate, separate billing, schedules, labels, tags, history, deletion and denial across accounts',
  );
})()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await worker.close();
    await queue.close();
    await db.$disconnect();
  });
