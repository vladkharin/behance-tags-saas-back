import type { Queue } from 'bullmq';
import type { BehanceStage } from './behance-response';

// One scanner worker. BullMQ checks the shared limiter on dequeue and when
// fetching the next job at completion. This is a local pacing policy.
export const scannerLimiter = { max: 1, duration: 15_000 };

export function retryAfterMs(value: unknown, now = Date.now()): number | null {
  if (typeof value !== 'string' || value.length > 64) return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) {
    const ms = Number(text) * 1000;
    return Number.isSafeInteger(ms) && ms > 0 ? ms : null;
  }
  const time = Date.parse(text);
  return time > now && new Date(time).toUTCString() === text
    ? time - now
    : null;
}

export function pauseMs(
  stage: BehanceStage,
  status: number | null,
  retry: number | null,
) {
  if (status === 429) return Math.max(300_000, retry ?? 0);
  if (status !== 403) return 0;
  if (stage === 'metadata' && !retry) return 0;
  return Math.max(60_000, retry ?? 0);
}

// Same key/value as BullMQ 6 RedisQueueBackend.setRateLimit. Extend atomically:
// queue.rateLimit() by itself can shorten an existing Retry-After. A manual
// container can only reserve an idle queue. Its lease expires even on failure.
const script = `
local key = KEYS[1]
local ttl = redis.call('PTTL', key)
local duration = tonumber(ARGV[1])
local mode = ARGV[2]
if mode == 'reserve' then
  for i = 1, #KEYS do
    if redis.call('EXISTS', KEYS[i]) == 1 then return 0 end
  end
  redis.call('SET', key, ARGV[3], 'PX', ARGV[1])
  return duration
end
if mode == 'finish' and redis.call('GET', key) == ARGV[3] then
  ttl = -2
end
if ttl == -1 then return ttl end
if ttl >= duration then
  if mode == 'extend' then redis.call('SET', key, ARGV[4], 'KEEPTTL') end
  return ttl
end
redis.call('SET', key, ARGV[4], 'PX', ARGV[1])
return duration
`;

export async function scannerPause(
  queue: Queue,
  duration: number,
  mode: 'extend' | 'reserve' | 'finish' = 'extend',
  lease = '',
): Promise<number> {
  if (
    !Number.isSafeInteger(duration) ||
    duration <= 0 ||
    (mode !== 'extend' && !/^[1-9]\d{14}$/.test(lease))
  ) {
    throw new Error('Invalid scanner pause');
  }
  const client = await queue.getBackend().client;
  const keys = [
    queue.keys.limiter,
    queue.keys.active,
    queue.keys.wait,
    queue.keys.prioritized,
    queue.keys.delayed,
    queue.keys.paused,
  ];
  const command = 'berankedScannerPause';
  client.defineCommand(command, { numberOfKeys: keys.length, lua: script });
  return Number(
    await client.runCommand(command, [
      ...keys,
      String(duration),
      mode,
      lease,
      String(Number.MAX_SAFE_INTEGER),
    ]),
  );
}
