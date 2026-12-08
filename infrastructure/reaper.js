require('dotenv').config();

const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const INTERVAL_MS = parseInt(process.env.REAPER_INTERVAL_SECONDS || '60', 10) * 1000;
const LEASE_MINUTES = parseInt(process.env.LEASE_TIMEOUT_MINUTES || '15', 10);
const MAX_FAILURES = parseInt(process.env.MAX_RETRY_ATTEMPTS || '3', 10);

let isReaping = false;

async function reap() {
    if (isReaping) return;
    isReaping = true;
    const db = await pool.connect();
    try {
        await db.query('BEGIN');
        await db.query('SELECT pg_advisory_xact_lock(112233)');

        // Increment failure count / quarantine timed-out active leases
        const reaped = await db.query(`
            UPDATE automation_profiles p
            SET failure_count    = failure_count + 1,
                lease_expires_at = NULL,
                current_status   = CASE
                    WHEN failure_count + 1 >= $2 THEN 'quarantine'::profile_status_enum
                    ELSE 'idle'::profile_status_enum
                END,
                account_quarantine_reason = CASE
                    WHEN failure_count + 1 >= $2 THEN 'Exceeded max failures (zombie lease reaped)'
                    ELSE account_quarantine_reason
                END
            FROM job_profile_leases l
            WHERE l.profile_id      = p.profile_id
              AND l.execution_state = 'processing'
              AND p.current_status  = 'leased'
              AND (
                  (p.lease_expires_at IS NOT NULL AND p.lease_expires_at < NOW()) OR
                  l.leased_at < NOW() - make_interval(mins => $1)
              )
            RETURNING p.profile_id, l.job_id, p.current_status
        `, [LEASE_MINUTES, MAX_FAILURES]);

        // Mark timed-out and orphaned leases as zombie_reaped
        await db.query(`
            UPDATE job_profile_leases l
            SET released_at     = NOW(),
                execution_state = 'zombie_reaped'
            FROM automation_profiles p
            WHERE l.profile_id      = p.profile_id
              AND l.execution_state = 'processing'
              AND p.current_status != 'leased'
        `);

        for (const row of reaped.rows) {
            await db.query(
                'INSERT INTO framework_audit_logs (job_id, profile_id, event_message, is_error) VALUES ($1, $2, $3, true)',
                [row.job_id, row.profile_id, `Zombie lease reaped (status=${row.current_status})`]
            );
        }

        await db.query('COMMIT');
        if (reaped.rowCount > 0) {
            console.log(`[REAPER] Reaped ${reaped.rowCount} zombie profile(s)`);
        }
    } catch (e) {
        await db.query('ROLLBACK').catch(() => {});
        console.error('[REAPER] Error:', e.message);
    } finally {
        db.release();
        isReaping = false;
    }
}

console.log(`[TITAN-X] Reaper daemon online — interval ${INTERVAL_MS / 1000}s`);
const timer = setInterval(reap, INTERVAL_MS);
reap();

async function shutdown(signal) {
    console.log(`[REAPER] ${signal} received — shutting down...`);
    clearInterval(timer);
    await pool.end();
    process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
