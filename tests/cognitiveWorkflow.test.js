const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

function loadWithMocks(targetPath, mocks) {
    const originalLoad = Module._load;
    Module._load = function (request) {
        if (Object.prototype.hasOwnProperty.call(mocks, request)) {
            return mocks[request];
        }
        return originalLoad.apply(this, arguments);
    };
    delete require.cache[require.resolve(targetPath)];
    try {
        return require(targetPath);
    } finally {
        Module._load = originalLoad;
    }
}

const flowScheduler = loadWithMocks(require.resolve('../infrastructure/flowScheduler'), {
    dotenv: { config: () => ({}) },
    bullmq: { FlowProducer: class FakeFlowProducer {} },
    ioredis: class FakeRedis {}
});

test('computeCircadianWeight peaks during daytime/evening and troughs overnight', () => {
    // 2026-11-17T08:00:00Z is 03:00 AM in America/New_York (trough)
    const nightDate = new Date('2026-11-17T08:00:00Z');
    const nightWeight = flowScheduler.computeCircadianWeight('America/New_York', nightDate);
    assert.equal(nightWeight, 0.08);

    // 2026-11-17T20:00:00Z is 15:00 (3:00 PM) in America/New_York (peak)
    const peakDate = new Date('2026-11-17T20:00:00Z');
    const peakWeight = flowScheduler.computeCircadianWeight('America/New_York', peakDate);
    assert.ok(peakWeight > 0.9, `Expected peak weight > 0.9, got ${peakWeight}`);
});

test('rankRegionsByCircadian orders regions by current local activity intensity', () => {
    // At 13:00 UTC: London is 13:00 (high), New York is 08:00 (rising), LA is 05:00 (trough)
    const sampleDate = new Date('2026-11-17T13:00:00Z');
    const ranked = flowScheduler.rankRegionsByCircadian(['US-WEST', 'EU-WEST', 'US-EAST'], sampleDate);
    assert.equal(ranked[0].region, 'EU-WEST');
    assert.equal(ranked[ranked.length - 1].region, 'US-WEST');
});

test('buildSessionFlowSpec constructs parent target_watch with warmup child', () => {
    const spec = flowScheduler.buildSessionFlowSpec(
        { video_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', region: 'EU-WEST' },
        { delayMs: 15000 }
    );
    assert.equal(spec.name, 'watch_video');
    assert.equal(spec.data.mode, 'target_watch');
    assert.equal(spec.children.length, 1);
    assert.equal(spec.children[0].name, 'session_warmup');
    assert.equal(spec.children[0].data.mode, 'warmup');
    assert.equal(spec.children[0].opts.delay, 15000);
});