require('dotenv').config();

const { Pool } = require('pg');

function parsePositiveInt(val, fallback) {
    const n = parseInt(val, 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

const INTERVAL_MS = parsePositiveInt(process.env.REAPER_INTERVAL_SECONDS, 60) * 1000;
const LEASE_MINUTES = parsePositiveInt(process.env.LEASE_TIMEOUT_MINUTES, 15);
const MAX_FAILURES = parsePositiveInt(process.env.MAX_RETRY_ATTEMPTS, 3);

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
pool.on('error', (err) => console.error('[Reaper Pool Error]', err.message));

let isReaping = false;
let shuttingDown = false;

async function reap() {
    if (isReaping || shuttingDown) return;
    isReaping = true;
    let db;
    try {
        db = await pool.connect();
        await db.query('BEGIN');

        // 1. Reap leased profiles with expired processing leases
        const reaped = await db.query(
            `UPDATE public.automation_profiles p
             SET failure_count = p.failure_count + 1,
                 current_status = CASE
                     WHEN p.failure_count + 1 >= $2 THEN 'quarantine'::public.profile_status_enum
                     ELSE 'idle'::public.profile_status_enum
                 END,
                 account_quarantine_reason = CASE
                     WHEN p.failure_count + 1 >= $2 THEN 'Exceeded failure threshold via zombie lease reap'
                     ELSE p.account_quarantine_reason
                 END,
                 lease_expires_at = NULL
             FROM public.job_profile_leases l
             WHERE l.profile_id = p.profile_id
               AND l.execution_state = 'processing'
               AND p.current_status = 'leased'
               AND (
                   (p.lease_expires_at IS NOT NULL AND p.lease_expires_at < NOW())
                   OR l.leased_at < NOW() - make_interval(mins => $1)
               )
             RETURNING p.profile_id, l.job_id, p.current_status`,
            [LEASE_MINUTES, MAX_FAILURES]
        );

        // 2. Mark orphaned/reaped processing leases as zombie_reaped
        const orphanLeases = await db.query(
            `UPDATE public.job_profile_leases l
             SET released_at = NOW(), execution_state = 'zombie_reaped'
             FROM public.automation_profiles p
             WHERE l.profile_id = p.profile_id
               AND l.execution_state = 'processing'
               AND p.current_status != 'leased'
             RETURNING l.job_id, l.profile_id`
        );

        // 3. Reap orphaned 'leased' profiles that have NO matching 'processing' lease row
        const orphanProfiles = await db.query(
            `UPDATE public.automation_profiles p
             SET current_status = 'idle',
                 lease_expires_at = NULL
             WHERE p.current_status = 'leased'
               AND (
                   (p.lease_expires_at IS NOT NULL AND p.lease_expires_at < NOW())
                   OR (p.lease_expires_at IS NULL AND p.last_used_at < NOW() - make_interval(mins => $1))
               )
               AND NOT EXISTS (
                   SELECT 1 FROM public.job_profile_leases l
                   WHERE l.profile_id = p.profile_id AND l.execution_state = 'processing'
               )
             RETURNING p.profile_id`,
            [LEASE_MINUTES]
        );

        for (const row of reaped.rows) {
            await db.query(
                `INSERT INTO public.framework_audit_logs (job_id, profile_id, event_message, is_error)
                 VALUES ($1, $2, $3, TRUE)`,
                [row.job_id, row.profile_id, `Reaped zombie lease; profile set to ${row.current_status}`]
            );
        }

        for (const row of orphanProfiles.rows) {
            await db.query(
                `INSERT INTO public.framework_audit_logs (job_id, profile_id, event_message, is_error)
                 VALUES ('reaper:orphan', $1, 'Freed orphaned leased profile with no active lease row', TRUE)`,
                [row.profile_id]
            );
        }

        await db.query('COMMIT');

        if (reaped.rowCount > 0 || orphanLeases.rowCount > 0 || orphanProfiles.rowCount > 0) {
            console.log(
                `[Reaper] reaped=${reaped.rowCount} orphan_leases=${orphanLeases.rowCount} orphan_profiles=${orphanProfiles.rowCount}`
            );
        }
    } catch (err) {
        if (db) await db.query('ROLLBACK').catch(() => {});
        console.error('[Reaper Error]', err.message);
    } finally {
        if (db) db.release();
        isReaping = false;
    }
}

const timer = setInterval(reap, INTERVAL_MS);
reap();

async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(timer);
    console.log(`[Reaper] Shutting down (${signal})...`);
    try {
        await pool.end();
    } catch (err) {
        console.error('[Reaper] pool.end error:', err.message);
    }
    process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));