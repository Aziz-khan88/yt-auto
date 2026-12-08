require('dotenv').config();

const { Client } = require('pg');
const https = require('https');

let reconnectDelay = 1000;
const MAX_DELAY = 30000;
let activeClient = null;
let reconnectTimer = null;
let shuttingDown = false;

function sendDiscordAlert(profileId) {
    if (!process.env.DISCORD_WEBHOOK_URL) return;

    const payload = JSON.stringify({
        username: 'TITAN Guard',
        embeds: [{
            title: '⚠️ WARNING: Profile Quarantined',
            description: `Profile \`${profileId}\` has been quarantined after repeated failures.`,
            color: 15158332,
            timestamp: new Date().toISOString()
        }]
    });

    try {
        const url = new URL(process.env.DISCORD_WEBHOOK_URL);
        const req = https.request({
            hostname: url.hostname,
            port: url.port || undefined,
            path: url.pathname + url.search,
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload)
            }
        }, (res) => {
            res.resume();
            if (res.statusCode >= 400) {
                console.error(`[ALERT] Discord webhook returned ${res.statusCode}`);
            }
        });
        req.setTimeout(10000, () => {
            req.destroy(new Error('Discord webhook request timed out'));
        });
        req.on('error', e => console.error('[ALERT] Discord error:', e.message));
        req.write(payload);
        req.end();
    } catch (e) {
        console.error('[ALERT] Failed to send Discord alert:', e.message);
    }
}

function scheduleReconnect() {
    if (shuttingDown || reconnectTimer) return;
    const delay = reconnectDelay;
    reconnectDelay = Math.min(reconnectDelay * 2, MAX_DELAY);
    console.log(`[ALERT] Reconnecting in ${delay / 1000}s...`);
    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
    }, delay);
}

function cleanupClient() {
    if (!activeClient) return;
    const old = activeClient;
    activeClient = null;
    old.removeAllListeners();
    old.end().catch(() => {});
}

function connect() {
    if (shuttingDown) return;
    cleanupClient();

    const client = new Client({ connectionString: process.env.DATABASE_URL });
    activeClient = client;

    client.connect()
        .then(() => {
            reconnectDelay = 1000;
            console.log('[TITAN-X] Alert daemon connected — listening for quarantine events');
            return client.query('LISTEN quarantine_event');
        })
        .catch((err) => {
            console.error('[ALERT] Connection failed:', err.message);
            cleanupClient();
            scheduleReconnect();
        });

    client.on('notification', (msg) => {
        console.log(`[ALERT] Profile quarantined: ${msg.payload}`);
        sendDiscordAlert(msg.payload);
    });

    client.on('error', (err) => {
        console.error('[ALERT] PG client error:', err.message);
        cleanupClient();
        scheduleReconnect();
    });

    client.on('end', () => {
        if (shuttingDown) return;
        console.warn('[ALERT] PG connection ended, reconnecting...');
        cleanupClient();
        scheduleReconnect();
    });
}

async function shutdown(signal) {
    console.log(`[ALERT] ${signal} received — shutting down...`);
    shuttingDown = true;
    if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
    }
    cleanupClient();
    process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

connect();
