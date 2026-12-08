const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');

function loadWithMocks(targetPath, mocks) {
    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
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

function makeFakePool(handler) {
    const releases = [];
    const queries = [];
    const pool = {
        async connect() {
            const client = {
                released: 0,
                async query(sql, params) {
                    queries.push({ sql: sql.trim(), params });
                    return handler(sql, params);
                },
                release() {
                    client.released += 1;
                    releases.push(client.released);
                    if (client.released > 1) {
                        throw new Error('Release called on client which has already been released to the pool');
                    }
                }
            };
            return client;
        }
    };
    return { pool, queries, releases };
}

function makeFakeSpawn(exitCode, stdoutText, stderrText = '') {
    return () => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.kill = () => {};
        process.nextTick(() => {
            if (stdoutText) child.stdout.emit('data', Buffer.from(stdoutText));
            if (stderrText) child.stderr.emit('data', Buffer.from(stderrText));
            child.emit('close', exitCode);
        });
        return child;
    };
}

const jobProcessor = loadWithMocks(require.resolve('../infrastructure/jobProcessor'), {
    dotenv: { config: () => ({}) },
    pg: { Pool: class FakePool {} }
});

test('parseWorkerOutput extracts last JSON line when stdout has preamble', () => {
    const out = jobProcessor.parseWorkerOutput('WARN: something\n{"success":true,"watch_time":42.5}\n');
    assert.deepEqual(out, { success: true, watch_time: 42.5 });
});

test('jobProcessor releases each PG client exactly once on success', async () => {
    const { pool, releases, queries } = makeFakePool((sql) => {
        if (sql.includes('UPDATE automation_profiles') && sql.includes('RETURNING *')) {
            return {
                rows: [{
                    profile_id: 'useast-p001-abcd',
                    proxy_host: 'proxy-use1.secureproxy.io',
                    proxy_port: 1080,
                    damru_device_profile: 'google_pixel_8',
                    timezone_id: 'America/New_York',
                    locale_id: 'en-US'
                }]
            };
        }
        if (sql.includes('INSERT INTO job_profile_leases')) {
            return { rows: [{ lease_id: 99 }] };
        }
        return { rows: [] };
    });

    const processJob = jobProcessor.createProcessor({
        pool,
        spawnFn: makeFakeSpawn(0, '{"success":true,"watch_time":12.3}\n')
    });

    const result = await processJob({
        id: 'job-1',
        data: { region: 'US-EAST', video_url: 'https://www.youtube.com/watch?v=abc' }
    });

    assert.deepEqual(result, {
        success: true,
        profile_id: 'useast-p001-abcd',
        watch_time: 12.3
    });
    // Client 1 (acquire) and Client 2 (complete) each released once
    assert.deepEqual(releases, [1, 1]);
    assert.ok(queries.some(q => q.sql.includes('Watch time: 12.3s') || q.params?.some(p => String(p).includes('12.3s'))));
});

test('jobProcessor releases clients once and invokes quarantine SQL on failure', async () => {
    const { pool, releases, queries } = makeFakePool((sql) => {
        if (sql.includes('UPDATE automation_profiles') && sql.includes('RETURNING *')) {
            return {
                rows: [{
                    profile_id: 'useast-p002-efgh',
                    proxy_host: 'proxy-use1.secureproxy.io',
                    proxy_port: 1080,
                    damru_device_profile: 'google_pixel_8'
                }]
            };
        }
        if (sql.includes('INSERT INTO job_profile_leases')) {
            return { rows: [{ lease_id: 101 }] };
        }
        if (sql.includes('RETURNING current_status, failure_count')) {
            return { rows: [{ current_status: 'quarantine', failure_count: 3 }] };
        }
        return { rows: [] };
    });

    const processJob = jobProcessor.createProcessor({
        pool,
        spawnFn: makeFakeSpawn(1, '', 'Profile not logged in')
    });

    await assert.rejects(
        () => processJob({
            id: 'job-2',
            data: { region: 'US-EAST', video_url: 'https://www.youtube.com/watch?v=abc' }
        }),
        /Damru process exited 1: Profile not logged in/
    );

    // Must not double-release Client 1
    assert.deepEqual(releases, [1, 1]);
    const failUpdate = queries.find(q => q.sql.includes("WHEN failure_count + 1 >= $2 THEN 'quarantine'"));
    assert.ok(failUpdate, 'Expected failure update to include quarantine threshold transition');
    assert.ok(failUpdate.sql.includes('lease_expires_at = NULL'));
});
