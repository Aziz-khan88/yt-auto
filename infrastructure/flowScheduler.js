require('dotenv').config();

const { FlowProducer } = require('bullmq');
const Redis = require('ioredis');

const REGION_TIMEZONES = {
    'US-EAST': 'America/New_York',
    'US-WEST': 'America/Los_Angeles',
    'EU-WEST': 'Europe/London',
};

function getLocalHour(timezoneId = 'America/New_York', date = new Date()) {
    try {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: timezoneId,
            hour: 'numeric',
            hour12: false,
        }).formatToParts(date);
        const hourPart = parts.find(p => p.type === 'hour');
        const hour = parseInt(hourPart?.value ?? '12', 10);
        return Number.isFinite(hour) ? hour % 24 : 12;
    } catch (_) {
        return date.getUTCHours();
    }
}

/**
 * Circadian activity intensity lambda(h) in [0.08, 1.0]:
 * Peaks in afternoon/evening local time (14:00 - 21:00) and troughs at 03:00 - 06:00.
 */
function computeCircadianWeight(timezoneId = 'America/New_York', date = new Date()) {
    const h = getLocalHour(timezoneId, date);
    if (h < 6) return 0.08;
    const rad = (Math.PI * (h - 6)) / 18;
    const weight = Math.pow(Math.sin(rad), 2);
    return Number(Math.max(0.08, Math.min(1.0, weight)).toFixed(4));
}

function rankRegionsByCircadian(regions = ['US-EAST', 'US-WEST', 'EU-WEST'], date = new Date()) {
    return [...regions]
        .map(region => ({
            region,
            timezone: REGION_TIMEZONES[region] || 'America/New_York',
            weight: computeCircadianWeight(REGION_TIMEZONES[region] || 'America/New_York', date),
        }))
        .sort((a, b) => b.weight - a.weight);
}

/**
 * Builds a BullMQ FlowProducer DAG definition for a 3-stage organic session:
 *   Child 1 (warmup) -> Child 2 (watch_video) -> Parent (winddown_complete)
 * In BullMQ flows, children execute before their parent.
 */
function buildSessionFlowSpec(payload, options = {}) {
    const region = payload.region || 'US-EAST';
    const queueName = options.queueName || 'titan_jobs';
    const baseOpts = {
        attempts: parseInt(process.env.MAX_RETRY_ATTEMPTS || '3', 10),
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: { age: 3600, count: 1000 },
        removeOnFail: { age: 86400, count: 5000 },
    };

    const warmupDelayMs = Math.max(0, parseInt(options.delayMs || '0', 10) || 0);

    return {
        name: 'watch_video',
        queueName,
        data: {
            ...payload,
            region,
            mode: 'target_watch',
        },
        opts: baseOpts,
        children: [
            {
                name: 'session_warmup',
                queueName,
                data: {
                    video_url: 'https://www.youtube.com',
                    region,
                    mode: 'warmup',
                    watch_duration_ms: 25000,
                },
                opts: {
                    ...baseOpts,
                    delay: warmupDelayMs > 0 ? warmupDelayMs : undefined,
                },
            },
        ],
    };
}

function createFlowScheduler({ connection } = {}) {
    const redisConn = connection || new Redis({
        host: process.env.REDIS_HOST || '127.0.0.1',
        port: parseInt(process.env.REDIS_PORT || '6379', 10),
        password: process.env.REDIS_PASSWORD,
        maxRetriesPerRequest: null,
    });

    const flowProducer = new FlowProducer({ connection: redisConn });

    async function dispatchSessionFlow(payload, options = {}) {
        const spec = buildSessionFlowSpec(payload, options);
        return flowProducer.add(spec);
    }

    async function close() {
        await flowProducer.close();
        if (!connection) {
            await redisConn.quit();
        }
    }

    return {
        dispatchSessionFlow,
        close,
    };
}

module.exports = {
    REGION_TIMEZONES,
    getLocalHour,
    computeCircadianWeight,
    rankRegionsByCircadian,
    buildSessionFlowSpec,
    createFlowScheduler,
};