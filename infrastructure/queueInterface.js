require('dotenv').config();

const { Queue } = require('bullmq');
const Redis = require('ioredis');

const redis = new Redis({
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD,
    maxRetriesPerRequest: null
});

const queue = new Queue('titan_jobs', { connection: redis });

const RATE_LIMIT_SCRIPT = `
    local max = tonumber(ARGV[1]); local rate = tonumber(ARGV[2]); local now = tonumber(ARGV[3])
    local curr = tonumber(redis.call('GET', KEYS[1]) or max)
    local last = tonumber(redis.call('GET', KEYS[2]) or now)
    local delta = math.max(0, (now - last) / 1000)
    local new = math.min(max, curr + delta * rate)
    if new >= 1 then redis.call('SET', KEYS[1], new - 1); redis.call('SET', KEYS[2], now); return 1
    else redis.call('SET', KEYS[1], new); redis.call('SET', KEYS[2], now); return 0 end
`;

async function dispatchJob(payload) {
    const maxTokens = parseFloat(process.env.RATE_LIMIT_MAX_TOKENS || '50');
    const refillRate = parseFloat(process.env.RATE_LIMIT_REFILL_RATE || '5');
    const timeoutMs = parseInt(process.env.RATE_LIMIT_TIMEOUT_MS || '30000', 10);
    const deadline = Date.now() + timeoutMs;

    let attempts = 0;
    while (!(await redis.eval(
        RATE_LIMIT_SCRIPT, 2,
        'rate:tokens', 'rate:last',
        maxTokens,
        refillRate,
        Date.now()
    ))) {
        const delayMs = Math.min(1000 * Math.pow(2, attempts++), 10000);
        if (Date.now() + delayMs > deadline) {
            throw new Error('Rate limit timeout exceeded while queuing job');
        }
        await new Promise(r => setTimeout(r, delayMs));
    }

    const job = await queue.add('watch_video', payload, {
        attempts: parseInt(process.env.MAX_RETRY_ATTEMPTS || '3', 10),
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: { age: 3600, count: 1000 },
        removeOnFail: { age: 86400, count: 5000 }
    });
    return job;
}

async function closeQueue() {
    await queue.close();
    await redis.quit();
}

module.exports = { dispatchJob, queue, closeQueue };
