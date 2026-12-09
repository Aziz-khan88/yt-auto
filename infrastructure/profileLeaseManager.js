class ProfileLeaseManager {
    constructor(pool, maxFailures = 3) {
        this.pool = pool;
        this.maxFailures = Number.isFinite(maxFailures) && maxFailures > 0 ? maxFailures : 3;
    }

    async leaseProfile(jobId, region, leaseMinutes = 15, profileId = null) {
        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');

            let selectRes;
            if (profileId) {
                selectRes = await client.query(
                    `SELECT * FROM public.automation_profiles
                     WHERE profile_id = $1 AND current_status = 'idle'
                     LIMIT 1 FOR UPDATE SKIP LOCKED`,
                    [profileId]
                );
            } else {
                selectRes = await client.query(
                    `SELECT * FROM public.automation_profiles
                     WHERE current_status = 'idle' AND proxy_region = $1
                     ORDER BY last_used_at ASC NULLS FIRST
                     LIMIT 1 FOR UPDATE SKIP LOCKED`,
                    [String(region).toUpperCase()]
                );
            }

            if (selectRes.rowCount === 0) {
                await client.query('ROLLBACK');
                return null;
            }

            const profile = selectRes.rows[0];

            await client.query(
                `UPDATE public.automation_profiles
                 SET current_status = 'leased',
                     lease_expires_at = NOW() + make_interval(mins => $1),
                     last_used_at = NOW()
                 WHERE profile_id = $2`,
                [leaseMinutes, profile.profile_id]
            );

            const leaseRes = await client.query(
                `INSERT INTO public.job_profile_leases (job_id, profile_id, execution_state)
                 VALUES ($1, $2, 'processing')
                 RETURNING lease_id, leased_at`,
                [String(jobId), profile.profile_id]
            );

            await client.query(
                `INSERT INTO public.framework_audit_logs (job_id, profile_id, event_message, is_error)
                 VALUES ($1, $2, $3, FALSE)`,
                [String(jobId), profile.profile_id, `Leased profile for region ${profile.proxy_region}`]
            );

            await client.query('COMMIT');
            return {
                lease_id: leaseRes.rows[0].lease_id,
                profile_id: profile.profile_id,
                profile
            };
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    async releaseProfile(leaseId, profileId, opts = {}) {
        const {
            jobId = `lease:${leaseId}`,
            state = 'completed',
            incrementFailure = false,
            quarantineReason = null,
            updatedCookies = null,
            auditMessage = null
        } = opts;

        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');

            const leaseUpdate = await client.query(
                `UPDATE public.job_profile_leases
                 SET released_at = NOW(), execution_state = $1
                 WHERE lease_id = $2 AND execution_state = 'processing'`,
                [state, leaseId]
            );

            // Guard against race with reaper.js: if already reaped/released, do NOT clobber profile state.
            if (leaseUpdate.rowCount === 0) {
                await client.query('ROLLBACK');
                return { released: false, alreadyReaped: true };
            }

            if (quarantineReason) {
                await client.query(
                    `UPDATE public.automation_profiles
                     SET current_status = 'quarantine',
                         failure_count = failure_count + 1,
                         account_quarantine_reason = $1,
                         lease_expires_at = NULL
                     WHERE profile_id = $2`,
                    [quarantineReason, profileId]
                );
            } else if (incrementFailure) {
                await client.query(
                    `UPDATE public.automation_profiles
                     SET failure_count = failure_count + 1,
                         current_status = CASE
                             WHEN failure_count + 1 >= $1 THEN 'quarantine'::public.profile_status_enum
                             ELSE 'idle'::public.profile_status_enum
                         END,
                         account_quarantine_reason = CASE
                             WHEN failure_count + 1 >= $1 THEN COALESCE(account_quarantine_reason, 'Exceeded max retry failures')
                             ELSE account_quarantine_reason
                         END,
                         lease_expires_at = NULL
                     WHERE profile_id = $2`,
                    [this.maxFailures, profileId]
                );
            } else {
                await client.query(
                    `UPDATE public.automation_profiles
                     SET current_status = 'idle',
                         failure_count = 0,
                         lease_expires_at = NULL,
                         session_cookies = COALESCE($1, session_cookies)
                     WHERE profile_id = $2`,
                    [updatedCookies, profileId]
                );
            }

            await client.query(
                `INSERT INTO public.framework_audit_logs (job_id, profile_id, event_message, is_error)
                 VALUES ($1, $2, $3, $4)`,
                [
                    String(jobId),
                    profileId,
                    auditMessage || `Released lease ${leaseId} with state ${state}`,
                    state === 'failed' || Boolean(quarantineReason)
                ]
            );

            await client.query('COMMIT');
            return { released: true, alreadyReaped: false };
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }
}

module.exports = ProfileLeaseManager;