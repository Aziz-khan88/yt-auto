const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

function loadDashboardWithStubs() {
    const originalLoad = Module._load;
    const noop = () => {};
    const stubs = {
        dotenv: { config: noop },
        express: () => ({ use: noop, get: noop, post: noop, delete: noop }),
        pg: { Pool: class {}, Client: class {} },
        ioredis: class {},
        jsonwebtoken: { sign: noop, verify: noop },
        ws: { WebSocketServer: class {}, WebSocket: { OPEN: 1 } }
    };
    Module._load = function (request) {
        if (Object.prototype.hasOwnProperty.call(stubs, request)) {
            return stubs[request];
        }
        return originalLoad.apply(this, arguments);
    };
    const target = require.resolve('../dashboard/server');
    delete require.cache[target];
    try {
        return require(target);
    } finally {
        Module._load = originalLoad;
    }
}

const serverHelpers = loadDashboardWithStubs();

test('timingSafeCompare matches equal strings and rejects unequal strings/types', () => {
    assert.equal(serverHelpers.timingSafeCompare('secret123', 'secret123'), true);
    assert.equal(serverHelpers.timingSafeCompare('secret123', 'secret124'), false);
    assert.equal(serverHelpers.timingSafeCompare('short', 'much-longer-secret'), false);
    assert.equal(serverHelpers.timingSafeCompare(null, 'secret'), false);
});

test('parseLogsLimit handles invalid, negative, and oversized limits safely', () => {
    assert.equal(serverHelpers.parseLogsLimit(undefined), 100);
    assert.equal(serverHelpers.parseLogsLimit('abc'), 100);
    assert.equal(serverHelpers.parseLogsLimit('-10'), 100);
    assert.equal(serverHelpers.parseLogsLimit('0'), 100);
    assert.equal(serverHelpers.parseLogsLimit('50'), 50);
    assert.equal(serverHelpers.parseLogsLimit('9999'), 500);
});

test('validateDispatchPayload validates URL protocol and region allowlist', () => {
    assert.equal(serverHelpers.validateDispatchPayload({}).valid, false);
    assert.equal(
        serverHelpers.validateDispatchPayload({ video_url: 'file:///etc/passwd', region: 'US-EAST' }).valid,
        false
    );
    assert.equal(
        serverHelpers.validateDispatchPayload({ video_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', region: 'MARS' }).valid,
        false
    );
    const ok = serverHelpers.validateDispatchPayload({
        video_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        region: 'US-EAST'
    });
    assert.equal(ok.valid, true);
    assert.equal(ok.region, 'US-EAST');
});
