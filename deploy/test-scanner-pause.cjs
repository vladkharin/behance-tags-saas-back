// Run only against an ephemeral local Redis, never the application queue.
const { Queue, Worker } = require('bullmq');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const {
  scannerPause,
  scannerLimiter,
} = require('../dist/src/scraper/behance-pause');
const connection = { host: '127.0.0.1', port: 6379 };
const name = 'scanner-test-' + randomUUID();
const queue = new Queue(name, { connection });
const lease = '113456789012345';
let worker;
const deadline = setTimeout(() => process.exit(2), 15000);
async function test() {
  assert.equal(await scannerPause(queue, 2000, 'reserve', lease), 2000);
  assert.equal(await scannerPause(queue, 500, 'reserve', lease), 0);
  assert.ok(
    (await scannerPause(queue, 300, 'finish', '113456789012344')) > 1000,
  );
  assert.equal(await scannerPause(queue, 300, 'finish', lease), 300);
  const started = [];
  let pausedAt;
  const finished = new Promise((resolve, reject) => {
    worker = new Worker(
      name,
      async (job) => {
        started.push(Date.now());
        assert.equal(job.attemptsMade, 0);
        assert.equal(await scannerPause(queue, 1000, 'reserve', lease), 0);
        if (started.length === 1) {
          pausedAt = Date.now();
          await Promise.all([
            scannerPause(queue, 1800),
            scannerPause(queue, 500),
          ]);
          assert.ok((await queue.getRateLimitTtl(1)) > 1200);
        }
      },
      { connection, limiter: { ...scannerLimiter, duration: 150 } },
    );
    worker.on('error', reject);
    worker.on('failed', (_, e) => reject(e));
    worker.on('completed', () => {
      if (started.length === 2) resolve();
    });
  });
  const added = Date.now();
  await queue.addBulk([
    { name: 'first', data: {} },
    { name: 'second', data: {} },
  ]);
  await finished;
  assert.ok(started[1] - pausedAt >= 1790);
  console.log({
    jobs: started.length,
    firstWaitMs: started[0] - added,
    denialWaitMs: started[1] - pausedAt,
  });
}
test()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await worker?.close();
    await queue.close();
    clearTimeout(deadline);
  });
