const { dispatchJob, closeQueue } = require('./queueInterface');

async function main() {
    const payload = {
        video_url: process.argv[2] || 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        region: process.argv[3] || 'US-EAST'
    };
    console.log('[DISPATCH] Sending job:', payload);
    try {
        const job = await dispatchJob(payload);
        console.log('[DISPATCH] Queued job ID:', job.id);
    } finally {
        await closeQueue();
    }
}

main().catch(e => {
    console.error(e);
    process.exit(1);
});
