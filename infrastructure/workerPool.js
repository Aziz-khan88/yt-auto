require('dotenv').config();

const { Worker } = require('bullmq');
const path = require('path');
const http = require('http');

const redisConfig = {
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD,
    maxRetriesPerRequest: null
};

const worker = new Worker(
    'titan_jobs',
    path.join(__dirname, 'jobProcessor.js'),
    {
        connection: redisConfig,
        concurrency: parseInt(process.env.WORKER_CONCURRENCY || '5', 10)
    }
);

worker.on('completed', job => console.log(`[WORKER] Job ${job.id} completed`));
worker.on('failed', (job, err) => console.error(`[WORKER] Job ${job?.id} failed: ${err.message}`));

const healthServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
}).listen(8080);

console.log('[TITAN-X] Worker pool online');

async function shutdown() {
    console.log('[TITAN-X] Shutting down worker pool...');
    await worker.close();
    healthServer.close();
    process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
