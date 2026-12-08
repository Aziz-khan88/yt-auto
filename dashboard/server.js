require('dotenv').config();

const express = require('express');
const http = require('http');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const Redis = require('ioredis');
const { WebSocketServer, WebSocket } = require('ws');
const path = require('path');

const ALLOWED_REGIONS = new Set(['US-EAST', 'US-WEST', 'EU-WEST']);

function timingSafeCompare(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const digestA = crypto.createHash('sha256').update(a).digest();
    const digestB = crypto.createHash('sha256').update(b).digest();
    return crypto.timingSafeEqual(digestA, digestB);
}

function parseLogsLimit(rawLimit, defaultLimit = 100, maxLimit = 500) {
    if (rawLimit === undefined || rawLimit === null || rawLimit === '') return defaultLimit;
    const parsed = Number.parseInt(String(rawLimit), 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return defaultLimit;
    return Math.min(parsed, maxLimit);
}

function validateDispatchPayload(body) {
    const { video_url, region } = body || {};
    if (typeof video_url !== 'string' || !video_url.trim()) {
        return { valid: false, error: 'video_url and region are required' };
    }
    if (typeof region !== 'string' || !ALLOWED_REGIONS.has(region)) {
        return { valid: false, error: `Invalid region. Allowed: ${Array.from(ALLOWED_REGIONS).join(', ')}` };
    }
    let parsedUrl;
    try {
        parsedUrl = new URL(video_url.trim());
    } catch (_) {
        return { valid: false, error: 'Invalid video_url format' };
    }
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
        return { valid: false, error: 'video_url must use http or https protocol' };
    }
    return { valid: true, video_url: parsedUrl.toString(), region };
}

function createDashboardServer() {
    const JWT_SECRET = process.env.JWT_SECRET;
    const ADMIN_USER = process.env.ADMIN_USER;
    const ADMIN_PASS = process.env.ADMIN_PASS;
    if (!JWT_SECRET) throw new Error('JWT_SECRET env var is required');
    if (!ADMIN_USER) throw new Error('ADMIN_USER env var is required');
    if (!ADMIN_PASS) throw new Error('ADMIN_PASS env var is required');

    const app = express();
    const server = http.createServer(app);
    app.use(express.json());

    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const redis = new Redis({
        host: process.env.REDIS_HOST || 'redis',
        port: parseInt(process.env.REDIS_PORT || '6379', 10),
        password: process.env.REDIS_PASSWORD,
    });

    function signToken(user) {
        return jwt.sign({ user }, JWT_SECRET, { expiresIn: '24h' });
    }

    function verifyToken(token) {
        return jwt.verify(token, JWT_SECRET);
    }

    function authMiddleware(req, res, next) {
        const header = req.headers.authorization || '';
        const token = header.startsWith('Bearer ') ? header.slice(7) : null;
        if (!token) return res.status(401).json({ error: 'Missing token' });
        try {
            req.user = verifyToken(token);
            next();
        } catch (e) {
            const msg = e.name === 'TokenExpiredError' ? 'Token expired' : 'Invalid token';
            res.status(401).json({ error: msg });
        }
    }

    app.use(express.static(path.join(__dirname, 'public')));

    app.post('/api/auth/login', (req, res) => {
        const { username, password } = req.body || {};
        if (timingSafeCompare(username, ADMIN_USER) && timingSafeCompare(password, ADMIN_PASS)) {
            const token = signToken(username);
            return res.json({ token, expiresIn: '24h' });
        }
        res.status(401).json({ error: 'Invalid credentials' });
    });

    app.get('/health', (req, res) => res.json({ status: 'ok', ts: Date.now() }));

    // ── WebSocket server ───────────────────────────────────────────────────
    const wss = new WebSocketServer({ noServer: true });
    const wsClients = new Set();

    server.on('upgrade', (req, socket, head) => {
        const parsed = new URL(req.url, 'http://localhost');
        const token = parsed.searchParams.get('token');

        let valid = false;
        try {
            if (token) {
                verifyToken(token);
                valid = true;
            }
        } catch (_) {}

        if (!valid) {
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
            return;
        }

        wss.handleUpgrade(req, socket, head, (ws) => {
            wss.emit('connection', ws, req);
        });
    });

    wss.on('connection', (ws) => {
        wsClients.add(ws);
        ws.on('close', () => wsClients.delete(ws));
        ws.on('error', () => wsClients.delete(ws));
        pushSnapshot().catch(() => {});
    });

    function broadcast(type, data) {
        const msg = JSON.stringify({ type, data, ts: Date.now() });
        for (const ws of wsClients) {
            if (ws.readyState === WebSocket.OPEN) ws.send(msg);
        }
    }

    // ── Data fetchers ──────────────────────────────────────────────────────
    async function getStats() {
        const { rows } = await pool.query(`
            SELECT current_status, COUNT(*) as count
            FROM automation_profiles GROUP BY current_status
        `);
        const s = { idle: 0, leased: 0, quarantine: 0 };
        rows.forEach(r => { s[r.current_status] = parseInt(r.count, 10); });
        return s;
    }

    async function getQueue() {
        const [waiting, active, delayed, failed] = await Promise.all([
            redis.llen('bull:titan_jobs:wait'),
            redis.llen('bull:titan_jobs:active'),
            redis.zcard('bull:titan_jobs:delayed'),
            redis.zcard('bull:titan_jobs:failed'),
        ]);
        return { waiting, active, delayed, failed };
    }

    async function getProfiles() {
        const { rows } = await pool.query(`
            SELECT profile_id, current_status, proxy_region,
                   damru_device_profile, failure_count, last_used_at,
                   google_email, account_quarantine_reason
            FROM automation_profiles
            ORDER BY last_used_at DESC NULLS LAST
        `);
        return rows;
    }

    async function pushSnapshot() {
        try {
            const [stats, queue, profiles] = await Promise.all([
                getStats(), getQueue(), getProfiles()
            ]);
            broadcast('snapshot', { stats, queue, profiles });
        } catch (e) {
            console.error('[WS] Snapshot error:', e.message);
        }
    }

    const snapshotTimer = setInterval(pushSnapshot, 4000);

    // ── Resilient PG LISTEN for quarantine events ──────────────────────────
    let pgListener = null;
    let listenerTimer = null;
    let listenerDelay = 1000;
    let shuttingDown = false;

    function cleanupListener() {
        if (!pgListener) return;
        const old = pgListener;
        pgListener = null;
        old.removeAllListeners();
        old.end().catch(() => {});
    }

    function scheduleListenerReconnect() {
        if (shuttingDown || listenerTimer) return;
        const delay = listenerDelay;
        listenerDelay = Math.min(listenerDelay * 2, 30000);
        listenerTimer = setTimeout(() => {
            listenerTimer = null;
            startPgListener();
        }, delay);
    }

    function startPgListener() {
        if (shuttingDown) return;
        cleanupListener();
        const { Client } = require('pg');
        const listener = new Client({ connectionString: process.env.DATABASE_URL });
        pgListener = listener;

        listener.connect()
            .then(() => {
                listenerDelay = 1000;
                return listener.query('LISTEN quarantine_event');
            })
            .catch((e) => {
                console.error('[WS] Could not start PG listener:', e.message);
                cleanupListener();
                scheduleListenerReconnect();
            });

        listener.on('notification', (msg) => {
            console.log(`[WS] Quarantine event: profile ${msg.payload}`);
            broadcast('quarantine', { profile_id: msg.payload });
            pushSnapshot().catch(() => {});
        });

        listener.on('error', (e) => {
            console.error('[WS] PG listener error:', e.message);
            cleanupListener();
            scheduleListenerReconnect();
        });

        listener.on('end', () => {
            if (shuttingDown) return;
            cleanupListener();
            scheduleListenerReconnect();
        });
    }

    startPgListener();

    // ── Protected API ──────────────────────────────────────────────────────
    app.use('/api', authMiddleware);

    function handleInternalError(res, context, err) {
        console.error(`[API] ${context}:`, err.message);
        res.status(500).json({ error: 'Internal server error' });
    }

    app.get('/api/stats', async (req, res) => {
        try { res.json(await getStats()); }
        catch (e) { handleInternalError(res, 'GET /api/stats', e); }
    });

    app.get('/api/queue', async (req, res) => {
        try { res.json(await getQueue()); }
        catch (e) { handleInternalError(res, 'GET /api/queue', e); }
    });

    app.get('/api/profiles', async (req, res) => {
        try { res.json(await getProfiles()); }
        catch (e) { handleInternalError(res, 'GET /api/profiles', e); }
    });

    app.get('/api/profiles/:id', async (req, res) => {
        try {
            const { rows } = await pool.query(
                'SELECT * FROM automation_profiles WHERE profile_id = $1',
                [req.params.id]
            );
            if (!rows[0]) return res.status(404).json({ error: 'Profile not found' });
            delete rows[0].session_cookies;
            delete rows[0].google_password;
            res.json(rows[0]);
        } catch (e) { handleInternalError(res, 'GET /api/profiles/:id', e); }
    });

    app.get('/api/logs', async (req, res) => {
        try {
            const limit = parseLogsLimit(req.query.limit);
            const { rows } = await pool.query(
                'SELECT * FROM framework_audit_logs ORDER BY timestamp DESC LIMIT $1',
                [limit]
            );
            res.json(rows);
        } catch (e) { handleInternalError(res, 'GET /api/logs', e); }
    });

    let queueModule = null;
    app.post('/api/dispatch', async (req, res) => {
        try {
            const check = validateDispatchPayload(req.body);
            if (!check.valid) return res.status(400).json({ error: check.error });
            if (!queueModule) queueModule = require('../infrastructure/queueInterface');
            const job = await queueModule.dispatchJob({
                video_url: check.video_url,
                region: check.region
            });
            broadcast('dispatch', { job_id: job.id, video_url: check.video_url, region: check.region });
            res.json({ status: 'queued', job_id: job.id });
        } catch (e) { handleInternalError(res, 'POST /api/dispatch', e); }
    });

    app.post('/api/profiles/:id/reset', async (req, res) => {
        try {
            const { rows } = await pool.query(`
                UPDATE automation_profiles
                SET failure_count = 0, current_status = 'idle',
                    lease_expires_at = NULL, account_quarantine_reason = NULL
                WHERE profile_id = $1
                RETURNING profile_id, current_status, failure_count
            `, [req.params.id]);
            if (!rows[0]) return res.status(404).json({ error: 'Profile not found' });
            await pool.query(
                'INSERT INTO framework_audit_logs (job_id, profile_id, event_message) VALUES ($1, $2, $3)',
                ['dashboard', req.params.id, `Profile reset by ${req.user.user} via dashboard`]
            );
            broadcast('profile_updated', rows[0]);
            pushSnapshot().catch(() => {});
            res.json({ ok: true, profile: rows[0] });
        } catch (e) { handleInternalError(res, 'POST /api/profiles/:id/reset', e); }
    });

    app.post('/api/profiles/:id/quarantine', async (req, res) => {
        try {
            const reason = String(req.body?.reason || 'Manually quarantined via dashboard').slice(0, 500);
            const { rows } = await pool.query(`
                UPDATE automation_profiles
                SET current_status = 'quarantine', lease_expires_at = NULL,
                    account_quarantine_reason = $2
                WHERE profile_id = $1
                RETURNING profile_id, current_status, account_quarantine_reason
            `, [req.params.id, reason]);
            if (!rows[0]) return res.status(404).json({ error: 'Profile not found' });
            await pool.query(
                'INSERT INTO framework_audit_logs (job_id, profile_id, event_message) VALUES ($1, $2, $3)',
                ['dashboard', req.params.id, `Profile quarantined by ${req.user.user}: ${reason}`]
            );
            broadcast('profile_updated', rows[0]);
            pushSnapshot().catch(() => {});
            res.json({ ok: true, profile: rows[0] });
        } catch (e) { handleInternalError(res, 'POST /api/profiles/:id/quarantine', e); }
    });

    app.delete('/api/profiles/:id', async (req, res) => {
        try {
            const { rowCount } = await pool.query(
                'DELETE FROM automation_profiles WHERE profile_id = $1',
                [req.params.id]
            );
            if (!rowCount) return res.status(404).json({ error: 'Profile not found' });
            await pool.query(
                'INSERT INTO framework_audit_logs (job_id, profile_id, event_message) VALUES ($1, $2, $3)',
                ['dashboard', req.params.id, `Profile deleted by ${req.user.user} via dashboard`]
            );
            broadcast('profile_deleted', { profile_id: req.params.id });
            pushSnapshot().catch(() => {});
            res.json({ ok: true, deleted: req.params.id });
        } catch (e) { handleInternalError(res, 'DELETE /api/profiles/:id', e); }
    });

    app.get('/api/metrics', async (req, res) => {
        try {
            const [stats, queue] = await Promise.all([getStats(), getQueue()]);
            const { rows: [l] } = await pool.query(`
                SELECT COUNT(*) as total,
                       COUNT(*) FILTER (WHERE execution_state = 'completed')     as completed,
                       COUNT(*) FILTER (WHERE execution_state = 'failed')        as failed,
                       COUNT(*) FILTER (WHERE execution_state = 'zombie_reaped') as reaped
                FROM job_profile_leases
            `);
            const lines = [
                '# HELP titan_profiles_idle Number of idle profiles',
                '# TYPE titan_profiles_idle gauge',
                `titan_profiles_idle ${stats.idle}`,
                '# HELP titan_profiles_leased Number of leased profiles',
                '# TYPE titan_profiles_leased gauge',
                `titan_profiles_leased ${stats.leased}`,
                '# HELP titan_profiles_quarantine Number of quarantined profiles',
                '# TYPE titan_profiles_quarantine gauge',
                `titan_profiles_quarantine ${stats.quarantine}`,
                '# HELP titan_queue_waiting Jobs waiting in queue',
                '# TYPE titan_queue_waiting gauge',
                `titan_queue_waiting ${queue.waiting}`,
                '# HELP titan_queue_active Jobs currently active',
                '# TYPE titan_queue_active gauge',
                `titan_queue_active ${queue.active}`,
                '# HELP titan_queue_delayed Delayed jobs',
                '# TYPE titan_queue_delayed gauge',
                `titan_queue_delayed ${queue.delayed}`,
                '# HELP titan_queue_failed Failed jobs in DLQ',
                '# TYPE titan_queue_failed gauge',
                `titan_queue_failed ${queue.failed}`,
                '# HELP titan_leases_total Total leases ever created',
                '# TYPE titan_leases_total counter',
                `titan_leases_total ${l.total}`,
                '# HELP titan_leases_completed Total completed leases',
                '# TYPE titan_leases_completed counter',
                `titan_leases_completed ${l.completed}`,
                '# HELP titan_leases_failed Total failed leases',
                '# TYPE titan_leases_failed counter',
                `titan_leases_failed ${l.failed}`,
                '# HELP titan_leases_zombie_reaped Total zombie-reaped leases',
                '# TYPE titan_leases_zombie_reaped counter',
                `titan_leases_zombie_reaped ${l.reaped}`,
            ];
            res.set('Content-Type', 'text/plain; version=0.0.4');
            res.send(lines.join('\n') + '\n');
        } catch (e) {
            console.error('[API] GET /api/metrics:', e.message);
            res.status(500).send('# ERROR: Internal server error\n');
        }
    });

    async function shutdown(signal) {
        console.log(`[TITAN-X] ${signal} received — shutting down...`);
        shuttingDown = true;
        clearInterval(snapshotTimer);
        if (listenerTimer) clearTimeout(listenerTimer);
        cleanupListener();
        for (const ws of wsClients) ws.close(1001, 'Server shutting down');
        await new Promise(resolve => server.close(resolve));
        if (queueModule) await queueModule.closeQueue().catch(() => {});
        await pool.end().catch(() => {});
        await redis.quit().catch(() => redis.disconnect());
        console.log('[TITAN-X] Shutdown complete.');
        process.exit(0);
    }

    return { app, server, shutdown };
}

if (require.main === module) {
    const { server, shutdown } = createDashboardServer();
    const PORT = parseInt(process.env.DASHBOARD_PORT || '3000', 10);
    server.listen(PORT, () => {
        console.log(`[TITAN-X] Dashboard  → http://localhost:${PORT}`);
        console.log(`[TITAN-X] WebSocket  → ws://localhost:${PORT}/ws?token=<jwt>`);
        console.log(`[TITAN-X] Metrics    → http://localhost:${PORT}/api/metrics`);
        console.log(`[TITAN-X] Login      → POST http://localhost:${PORT}/api/auth/login`);
    });
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
}

module.exports = {
    timingSafeCompare,
    parseLogsLimit,
    validateDispatchPayload,
    createDashboardServer,
};
