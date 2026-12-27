// Runs in the trusted API container. Never passes Redis credentials to Chromium.
const { Queue } = require('bullmq');
const { randomInt } = require('node:crypto');
const { scannerPause } = require('../dist/src/scraper/behance-pause');

async function main(queue) {
  const [, , mode, token] = process.argv;
  if (mode === 'reserve') {
    const lease = String(randomInt(100000000000000, 200000000000000));
    if (await scannerPause(queue, 180000, 'reserve', lease)) {
      console.log(lease);
      return;
    }
    throw new Error('Queue busy');
  }
  if (mode !== 'finish' || !token) throw new Error('Invalid mode');
  let delay = 60000;
  for await (const line of require('node:readline').createInterface({
    input: process.stdin,
  })) {
    if (
      !line.startsWith('{"event":"behance_access_pause",') ||
      line.length > 240
    )
      continue;
    const event = JSON.parse(line);
    if (
      [403, 429].includes(event.status) &&
      Number.isSafeInteger(event.duration)
    ) {
      delay = Math.max(delay, event.duration);
    }
  }
  const applied = await scannerPause(queue, delay, 'finish', token);
  console.error(JSON.stringify({ scannerPauseMs: applied }));
}
const queue = new Queue('scraper-queue', {
  connection: {
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: Number(process.env.REDIS_PORT) || 6379,
    password: process.env.REDIS_PASSWORD || undefined,
    connectTimeout: 4000,
    maxRetriesPerRequest: 1,
  },
});
queue.on('error', () => {});
main(queue)
  .catch(() => {
    console.error(
      'Scanner window unavailable. Check pending jobs, cooldown and Redis.',
    );
    process.exitCode = 1;
  })
  .finally(() => queue.close());
setTimeout(() => process.exit(2), 12000).unref();
