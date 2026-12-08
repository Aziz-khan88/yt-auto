require('dotenv').config();

const { spawn } = require('child_process');
const net = require('net');
const { Pool } = require('pg');

const defaultPool = new Pool({ connectionString: process.env.DATABASE_URL });

const REGIONAL_PROXY_HOSTS = {
    'US-EAST': ['proxy-use1.secureproxy.io', 'proxy-use2.secureproxy.io', 'proxy-use3.secureproxy.io'],
    'US-WEST': ['proxy-usw1.secureproxy.io', 'proxy-usw2.secureproxy.io', 'proxy-usw3.secureproxy.io'],
    'EU-WEST': ['proxy-euw1.secureproxy.io', 'proxy-euw2.secureproxy.io', 'proxy-euw3.secureproxy.io'],
};

function parseWorkerOutput(stdout) {
    const lines = String(stdout || '')
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
        if (lines[i].startsWith('{')) {
            try {
                return JSON.parse(lines[i]);
            } catch (_) {
                // Keep scanning earlier lines in case trailing braces were non-JSON
            }
        }
    }
    return {};
}

function classifyWorkerFailure(errorMessage) {
    const msg = String(errorMessage || '');
    if (
        msg.includes('ERR_PROXY:') ||
        msg.includes('ERR_SOCKS_CONNECTION_FAILED') ||
        msg.includes('ERR_PROXY_CONNECTION_FAILED') ||
        msg.includes('ERR_TUNNEL_CONNECTION_FAILED')
    ) {
        return 'proxy_error';
    }
    if (msg.includes('ERR_AUTH:') || msg.includes('Profile not logged in')) {
        return 'auth_error';
    }
    return 'execution_error';
}

function pickNextProxyHost(region, currentHost) {
    const hosts = REGIONAL_PROXY_HOSTS[region] || [];
    const alternatives = hosts.filter(h => h !== currentHost);
    if (alternatives.length === 0) return currentHost;
    return alternatives[Math.floor(Math.random() * alternatives.length)];
}

/**
 * Sub-second TCP preflight check against the SOCKS5 proxy host:port.
 * Returns { reachable: boolean, latencyMs: number }.
 */
function checkProxyPreflight(host, port, timeoutMs = 800) {
    return new Promise((resolve) => {
        const start = Date.now();
        const socket = new net.Socket();
        let settled = false;

        const finish = (reachable) => {
            if (settled) return;
            settled = true;
            socket.destroy();
            resolve({ reachable, latencyMs: Date.now() - start });
        };

        socket.setTimeout(timeoutMs);
        socket.once('connect', () => finish(true));
        socket.once('timeout', () => finish(false));
        socket.once('error', () => finish(false));

        try {
            socket.connect(Number(port), host);
        } catch (_) {
            finish(false);
        }
    });
}

async function acquireLease(pool, jobId, region, leaseTimeoutMinutes, cooldownMinutes = 0) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // Clear any leftover active lease for this job_id (e.g. after a hard worker crash)
        await client.query(
            `UPDATE job_profile_leases
             SET released_at = NOW(), execution_state = 'failed'
             WHERE job_id = $1 AND execution_state = 'processing'`,
            [String(jobId)]
        );

        const res = await client.query(`
            UPDATE automation_profiles
            SET current_status = 'leased',
                lease_expires_at = NOW() + make_interval(mins => $2)
            WHERE profile_id = (
                SELECT profile_id FROM automation_profiles
                WHERE current_status = 'idle'
                  AND proxy_region = $1
                  AND (lease_expires_at IS NULL OR lease_expires_at < NOW())
                  AND ($3 <= 0 OR last_used_at IS NULL OR last_used_at < NOW() - make_interval(mins => $3))
                ORDER BY (session_cookies IS NOT NULL AND session_cookies <> '') DESC,
                         failure_count ASC,
                         last_used_at NULLS FIRST
                LIMIT 1
                FOR UPDATE SKIP LOCKED
            )
            RETURNING *
        `, [region, leaseTimeoutMinutes, cooldownMinutes]);

        if (!res.rows[0]) {
            throw new Error(`No idle profile available in region ${region}`);
        }

        const profile = res.rows[0];
        const lease = await client.query(
            'INSERT INTO job_profile_leases (job_id, profile_id) VALUES ($1, $2) RETURNING lease_id',
            [String(jobId), profile.profile_id]
        );

        await client.query('COMMIT');
        return { profile, leaseId: lease.rows[0].lease_id };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

async function completeLease(pool, jobId, profileId, leaseId, watchTime, entryMode) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(
            `UPDATE automation_profiles
             SET current_status = 'idle',
                 failure_count = 0,
                 lease_expires_at = NULL,
                 last_used_at = NOW()
             WHERE profile_id = $1`,
            [profileId]
        );
        await client.query(
            `UPDATE job_profile_leases
             SET released_at = NOW(), execution_state = 'completed'
             WHERE lease_id = $1`,
            [leaseId]
        );
        const modeNote = entryMode ? ` (entry=${entryMode})` : '';
        await client.query(
            'INSERT INTO framework_audit_logs (job_id, profile_id, event_message) VALUES ($1, $2, $3)',
            [String(jobId), profileId, `Job completed successfully. Watch time: ${watchTime ?? 'unknown'}s${modeNote}`]
        );
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

async function failLease(pool, jobId, profile, leaseId, errorMessage, maxFailures) {
    const profileId = typeof profile === 'object' ? profile.profile_id : profile;
    const region = typeof profile === 'object' ? profile.proxy_region : null;
    const currentHost = typeof profile === 'object' ? profile.proxy_host : null;
    const failureKind = classifyWorkerFailure(errorMessage);

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        let status = 'idle';
        if (failureKind === 'proxy_error') {
            const nextHost = pickNextProxyHost(region, currentHost);
            const updated = await client.query(
                `UPDATE automation_profiles
                 SET current_status = 'idle'::profile_status_enum,
                     lease_expires_at = NULL,
                     proxy_host = COALESCE($2, proxy_host)
                 WHERE profile_id = $1
                 RETURNING current_status, failure_count, proxy_host`,
                [profileId, nextHost]
            );
            status = updated.rows[0]?.current_status || 'idle';
        } else {
            const increment = failureKind === 'auth_error' ? maxFailures : 1;
            const quarantineReason = failureKind === 'auth_error'
                ? `Immediate auth quarantine: ${errorMessage}`
                : `Exceeded ${maxFailures} consecutive failures: ${errorMessage}`;
            const updated = await client.query(
                `UPDATE automation_profiles
                 SET failure_count = failure_count + $4,
                     lease_expires_at = NULL,
                     current_status = CASE
                         WHEN failure_count + $4 >= $2 THEN 'quarantine'::profile_status_enum
                         ELSE 'idle'::profile_status_enum
                     END,
                     account_quarantine_reason = CASE
                         WHEN failure_count + $4 >= $2 THEN $3
                         ELSE account_quarantine_reason
                     END
                 WHERE profile_id = $1
                 RETURNING current_status, failure_count`,
                [profileId, maxFailures, quarantineReason, increment]
            );
            status = updated.rows[0]?.current_status || 'unknown';
        }

        await client.query(
            `UPDATE job_profile_leases
             SET released_at = NOW(), execution_state = 'failed'
             WHERE lease_id = $1`,
            [leaseId]
        );
        await client.query(
            'INSERT INTO framework_audit_logs (job_id, profile_id, event_message, is_error) VALUES ($1, $2, $3, true)',
            [String(jobId), profileId, `Job failed [${failureKind}] (status=${status}): ${errorMessage}`]
        );
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

function runDamruWorker(spawnFn, env, timeoutMs) {
    return new Promise((resolve, reject) => {
        const child = spawnFn('python3', ['damru_engine/damru_worker.py'], { env });

        let stdout = '';
        let stderr = '';
        let timedOut = false;

        child.stdout.on('data', d => { stdout += d; });
        child.stderr.on('data', d => { stderr += d; });

        const timer = setTimeout(() => {
            timedOut = true;
            child.kill('SIGTERM');
            const killTimer = setTimeout(() => {
                try { child.kill('SIGKILL'); } catch (_) {}
            }, 5000);
            killTimer.unref?.();
        }, timeoutMs);

        child.on('error', err => {
            clearTimeout(timer);
            reject(new Error(`Failed to spawn Damru process: ${err.message}`));
        });

        child.on('close', exitCode => {
            clearTimeout(timer);
            if (timedOut) {
                return reject(new Error(`Damru process timed out after ${timeoutMs}ms`));
            }
            if (exitCode !== 0) {
                return reject(new Error(`Damru process exited ${exitCode}: ${stderr.trim() || 'no stderr'}`));
            }
            resolve(parseWorkerOutput(stdout));
        });
    });
}

function createProcessor({ pool = defaultPool, spawnFn = spawn, preflightFn = null } = {}) {
    return async function processJob(job) {
        const leaseMinutes = parseInt(process.env.LEASE_TIMEOUT_MINUTES || '15', 10);
        const cooldownMinutes = parseInt(process.env.PROFILE_COOLDOWN_MINUTES || '0', 10);
        const maxFailures = parseInt(process.env.MAX_RETRY_ATTEMPTS || '3', 10);
        const defaultTimeout = Math.max((leaseMinutes * 60 - 15) * 1000, 30000);
        const timeoutMs = parseInt(process.env.JOB_TIMEOUT_MS || String(defaultTimeout), 10);

        const { profile, leaseId } = await acquireLease(
            pool,
            job.id,
            job.data.region,
            leaseMinutes,
            cooldownMinutes
        );

        try {
            // Optional fast TCP proxy preflight before spawning Python
            const runPreflight = preflightFn || (
                process.env.ENABLE_PROXY_PREFLIGHT === 'true' ? checkProxyPreflight : null
            );
            if (runPreflight) {
                const check = await runPreflight(profile.proxy_host, profile.proxy_port);
                if (!check.reachable) {
                    profile.proxy_host = pickNextProxyHost(
                        profile.proxy_region || job.data.region,
                        profile.proxy_host
                    );
                }
            }

            const result = await runDamruWorker(
                spawnFn,
                {
                    ...process.env,
                    JOB_ID: String(job.id),
                    PROFILE_ID: profile.profile_id,
                    PROXY_HOST: profile.proxy_host,
                    PROXY_PORT: String(profile.proxy_port),
                    PROXY_USER: process.env.SECURE_PROXY_USER || '',
                    PROXY_PASS: process.env.SECURE_PROXY_PASS || '',
                    TIMEZONE_ID: profile.timezone_id || 'America/New_York',
                    LOCALE_ID: profile.locale_id || 'en-US',
                    VIDEO_URL: job.data.video_url,
                    SEARCH_QUERY: job.data.search_query || '',
                    JOB_MODE: job.data.mode || 'target_watch',
                    WATCH_DURATION_MS: String(job.data.watch_duration_ms || process.env.WATCH_DURATION_MS || '240000'),
                    DAMRU_DEVICE: profile.damru_device_profile,
                    MASTER_ENCRYPTION_KEY: process.env.MASTER_ENCRYPTION_KEY,
                    DATABASE_URL: process.env.DATABASE_URL
                },
                timeoutMs
            );

            await completeLease(pool, job.id, profile.profile_id, leaseId, result?.watch_time, result?.entry_mode);
            return {
                success: true,
                profile_id: profile.profile_id,
                watch_time: result?.watch_time ?? null,
                entry_mode: result?.entry_mode ?? 'direct'
            };
        } catch (err) {
            await failLease(pool, job.id, profile, leaseId, err.message, maxFailures)
                .catch(e => console.error('[WORKER] Failed to release lease after error:', e.message));
            throw err;
        }
    };
}

const processor = createProcessor();
processor.createProcessor = createProcessor;
processor.parseWorkerOutput = parseWorkerOutput;
processor.classifyWorkerFailure = classifyWorkerFailure;
processor.pickNextProxyHost = pickNextProxyHost;
processor.checkProxyPreflight = checkProxyPreflight;

module.exports = processor;