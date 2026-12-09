// infrastructure/queueInterface.js
require('dotenv').config();

const { Queue } = require('bullmq');
const IORedis = require('ioredis');

const QUEUE_NAME = 'titan_jobs';

function parsePositiveInt(val, fallback) {
    const n = parseInt(val, 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

const connection = new IORedis({
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: parsePositiveInt(process.env.REDIS_PORT, 6379),
    password: process.env.REDIS_PASSWORD || undefined,
    maxRetriesPerRequest: null
});

connection.on('error', (err) => {
    console.error('[QueueInterface Redis Error]', err.message);
});

const jobQueue = new Queue(QUEUE_NAME, {
    connection,
    defaultJobOptions: {
        attempts: parsePositiveInt(process.env.MAX_RETRY_ATTEMPTS, 3),
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: { count: 1000, age: 86400 },
        removeOnFail: { count: 2000, age: 604800 }
    }
});

function validateVideoUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
        throw new Error('video_url is required');
    }
    let parsed;
    try {
        parsed = new URL(rawUrl.trim());
    } catch {
        throw new Error(`Invalid video_url: ${rawUrl}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`Disallowed URL scheme: ${parsed.protocol}`);
    }
    return parsed.toString();
}

async function dispatchJob(payload, opts = {}) {
    if (!payload || typeof payload !== 'object') {
        throw new Error('Job payload must be an object');
    }
    const videoUrl = validateVideoUrl(payload.video_url);
    const region = String(payload.region || 'US-EAST').trim().toUpperCase();
    const profileId = payload.profile_id ? String(payload.profile_id).trim() : null;

    const job = await jobQueue.add(
        'watch_video',
        {
            video_url: videoUrl,
            region,
            profile_id: profileId,
            metadata: payload.metadata && typeof payload.metadata === 'object' ? payload.metadata : {},
            dispatched_at: new Date().toISOString()
        },
        opts
    );
    return job;
}

async function closeQueue() {
    try {
        await jobQueue.close();
    } catch (err) {
        console.error('[QueueInterface] jobQueue.close error:', err.message);
    }
    try {
        await connection.quit();
    } catch {
        connection.disconnect();
    }
}

module.exports = { QUEUE_NAME, connection, jobQueue, dispatchJob, closeQueue, validateVideoUrl };