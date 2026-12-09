// infrastructure/dispatch_sample.js
require('dotenv').config();

const { dispatchJob, closeQueue } = require('./queueInterface');

async function main() {
    const payload = {
        video_url: process.argv[2] || 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        region: (process.argv[3] || 'US-EAST').trim().toUpperCase(),
        profile_id: process.argv[4] ? process.argv[4].trim() : null
    };
    const job = await dispatchJob(payload);
    console.log(`Dispatched job ${job.id} (${payload.region}) -> ${payload.video_url}`);
}

main()
    .catch((err) => {
        console.error('Dispatch failed:', err.message);
        process.exitCode = 1;
    })
    .finally(() => closeQueue());