require('dotenv').config();

const http = require('http');
const { Worker, DelayedError } = require('bullmq');
const IORedis = require('ioredis');
const { Pool } = require('pg');

const { QUEUE_NAME } = require('./queueInterface');
const ProfileLeaseManager = require('./profileLeaseManager');
const RateLimiter = require('./rateLimiter');
const { decryptPassword } = require('./cryptoUtil');
const { runDamruJob } = require('./damruBridge');

function parsePositiveInt(val, fallback) {
    const n = parseInt(val, 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}
function parsePositiveFloat(val, fallback) {
    const n = parseFloat(val);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

const WORKER_CONCURRENCY = parsePositiveInt(process.env.WORKER_CONCURRENCY, 2);
const LEASE_MINUTES = parsePositiveInt(process.env.LEASE_TIMEOUT_MINUTES, 15);
const MAX_FAILURES = parsePositiveInt(process.env.MAX_RETRY_ATTEMPTS, 3);
const DAMRU_TIMEOUT_MS = parsePositiveInt(process.env.DAMRU_TIMEOUT_MS, 180000);
const DAMRU_HEADLESS = process.env.DAMRU_HEADLESS !== 'false';
const HEALTH_PORT = parsePositiveInt(process.env.WORKER_HEALTH_PORT, 8080);
const RL_CAPACITY = parsePositiveInt(process.env.RATE_LIMIT_MAX_TOKENS, 10);
const RL_REFILL = parsePositiveFloat(process.env.RATE_LIMIT_REFILL_RATE, 0.5);

const dbPool = new Pool({ connectionString: process.env.DATABASE_URL });
dbPool.on('error', (err) => console.error('[Worker DB Pool Error]', err.message));

const redisConnection = new IORedis({
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: parsePositiveInt(process.env.REDIS_PORT, 6379),
    password: process.env.REDIS_PASSWORD || undefined,
    maxRetriesPerRequest: null
});
redisConnection.on('error', (err) => console.error('[Worker Redis Error]', err.message));

const leaseManager = new ProfileLeaseManager(dbPool, MAX_FAILURES);
const rateLimiter = new RateLimiter(redisConnection, { capacity: RL_CAPACITY, refillRate: RL_REFILL });

const worker = new Worker(
    QUEUE_NAME,
    async (job, token) => {
        const jobId = String(job.id);
        const videoUrl = job.data.video_url;
        const region = String(job.data.region || 'US-EAST').toUpperCase();
        const pinnedProfileId = job.data.profile_id || null;

        const rl = await rateLimiter.acquire(region);
        if (!rl.allowed) {
            const delayMs = Math.max(rl.retryAfterMs || 1000, 1000);
            await job.moveToDelayed(Date.now() + delayMs, token);
            throw new DelayedError();
        }

        const lease = await leaseManager.leaseProfile(jobId, region, LEASE_MINUTES, pinnedProfileId);
        if (!lease) {
            const delayMs = 5000;
            await job.moveToDelayed(Date.now() + delayMs, token);
            throw new DelayedError();
        }

        try {
            let decryptedPassword = '';
            try {
                decryptedPassword = decryptPassword(lease.profile.google_password);
            } catch (cryptoErr) {
                cryptoErr.isConfigError = true;
                throw cryptoErr;
            }

            const result = await runDamruJob({
                jobId,
                profile: { ...lease.profile, google_password: decryptedPassword },
                videoUrl,
                timeoutMs: DAMRU_TIMEOUT_MS,
                headless: DAMRU_HEADLESS
            });

            if (result.status !== 'ok') {
                const err = new Error(`Damru reported ${result.status}: ${result.error || 'unknown error'}`);
                err.damruStatus = result.status;
                if (result.status === 'captcha' || result.status === 'blocked') {
                    err.quarantineReason = `Damru ${result.status}: ${result.error || 'detected'}`;
                }
                throw err;
            }

            await leaseManager.releaseProfile(lease.lease_id, lease.profile_id, {
                jobId,
                state: 'completed',
                updatedCookies: result.cookies || null,
                auditMessage: `Job ${jobId} completed`
            });

            return result;
        } catch (err) {
            await leaseManager.releaseProfile(lease.lease_id, lease.profile_id, {
                jobId,
                state: 'failed',
                incrementFailure: !err.isConfigError,
                quarantineReason: err.quarantineReason || null,
                auditMessage: `Job ${jobId} failed: ${err.message}`
            }).catch((relErr) => console.error('[Worker] releaseProfile error:', relErr.message));
            throw err;
        }
    },
    {
        connection: redisConnection,
        concurrency: WORKER_CONCURRENCY,
        lockDuration: Math.max(300000, DAMRU_TIMEOUT_MS + 60000)
    }
);

worker.on('failed', (job, err) => {
    if (err instanceof DelayedError) return;
    console.error(`[Worker] Job ${job?.id} failed:`, err.message);
});

const healthServer = http.createServer(async (req, res) => {
    if (req.url !== '/health') {
        res.writeHead(404);
        return res.end('Not Found');
    }
    try {
        await Promise.all([dbPool.query('SELECT 1'), redisConnection.ping()]);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok' }));
    } catch (err) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'unhealthy', error: err.message }));
    }
});

healthServer.listen(HEALTH_PORT, () => {
    console.log(`[Worker] Health endpoint listening on :${HEALTH_PORT}`);
});

let shuttingDown = false;
async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Worker] Shutting down (${signal})...`);
    healthServer.close();
    await worker.close().catch(() => {});
    await dbPool.end().catch(() => {});
    await redisConnection.quit().catch(() => redisConnection.disconnect());
    process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));