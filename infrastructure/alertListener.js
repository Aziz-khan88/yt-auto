require('dotenv').config();

const { Client } = require('pg');

const WEBHOOK_URL = (process.env.DISCORD_WEBHOOK_URL || '').trim();
const RECONNECT_MS = 5000;
const HEARTBEAT_MS = 60000;

let client = null;
let reconnectTimer = null;
let heartbeatTimer = null;
let shuttingDown = false;

async function sendDiscordAlert(profileId, reason, region) {
    if (!WEBHOOK_URL) {
        console.warn(`[Alerts] Profile ${profileId} quarantined (DISCORD_WEBHOOK_URL unset).`);
        return;
    }
    const body = JSON.stringify({
        embeds: [{
            title: `Profile Quarantined: ${profileId}`,
            color: 0xe74c3c,
            fields: [
                { name: 'Region', value: region || 'unknown', inline: true },
                { name: 'Reason', value: String(reason || 'Unspecified').slice(0, 1000) }
            ],
            timestamp: new Date().toISOString()
        }]
    });

    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const res = await fetch(WEBHOOK_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body,
                signal: AbortSignal.timeout(10000)
            });
            if (res.ok) return;
            if (res.status === 429 || res.status >= 500) {
                const retryAfter = parseFloat(res.headers.get('retry-after') || '2') * 1000;
                await new Promise((r) => setTimeout(r, Math.min(Math.max(retryAfter, 1000), 15000)));
                continue;
            }
            console.error(`[Alerts] Discord rejected webhook (${res.status})`);
            return;
        } catch (err) {
            console.error(`[Alerts] Discord POST attempt ${attempt} failed:`, err.message);
            if (attempt < 3) await new Promise((r) => setTimeout(r, 1500 * attempt));
        }
    }
}

function scheduleReconnect() {
    if (shuttingDown || reconnectTimer) return;
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
    }, RECONNECT_MS);
}

async function connect() {
    if (shuttingDown) return;
    if (client) {
        try { await client.end(); } catch {}
        client = null;
    }

    const pgClient = new Client({
        connectionString: process.env.DATABASE_URL,
        keepAlive: true,
        keepAliveInitialDelayMillis: 30000
    });
    client = pgClient;

    pgClient.on('error', (err) => {
        console.error('[Alerts PG Error]', err.message);
        scheduleReconnect();
    });
    pgClient.on('end', () => {
        console.warn('[Alerts PG] Connection closed');
        scheduleReconnect();
    });

    pgClient.on('notification', async (msg) => {
        if (msg.channel !== 'quarantine_event' || !msg.payload) return;
        const profileId = msg.payload;
        try {
            const res = await pgClient.query(
                `SELECT proxy_region, account_quarantine_reason
                 FROM public.automation_profiles WHERE profile_id = $1`,
                [profileId]
            );
            const row = res.rows[0] || {};
            await sendDiscordAlert(profileId, row.account_quarantine_reason, row.proxy_region);
        } catch (err) {
            console.error('[Alerts] Notification handler failed:', err.message);
        }
    });

    try {
        await pgClient.connect();
        await pgClient.query('LISTEN quarantine_event');
        console.log('[Alerts] Listening on quarantine_event');

        heartbeatTimer = setInterval(async () => {
            try {
                await pgClient.query('SELECT 1');
            } catch (err) {
                console.error('[Alerts] Heartbeat failed:', err.message);
                scheduleReconnect();
            }
        }, HEARTBEAT_MS);
    } catch (err) {
        console.error('[Alerts] Initial connect failed:', err.message);
        scheduleReconnect();
    }
}

connect();

async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    clearTimeout(reconnectTimer);
    clearInterval(heartbeatTimer);
    console.log(`[Alerts] Shutting down (${signal})...`);
    if (client) await client.end().catch(() => {});
    process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));