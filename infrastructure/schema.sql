DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cluster_worker') THEN
        RAISE EXCEPTION 'Migration failure: cluster_worker role must be created first.';
    END IF;
END
$$;

DO $$
BEGIN
    CREATE TYPE public.profile_status_enum AS ENUM ('idle', 'leased', 'quarantine');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END
$$;

DO $$
BEGIN
    CREATE TYPE public.execution_state_enum AS ENUM (
        'processing', 'completed', 'failed', 'zombie_reaped', 'cancelled'
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END
$$;

CREATE TABLE IF NOT EXISTS public.automation_profiles (
    profile_id VARCHAR(50) PRIMARY KEY,
    proxy_region VARCHAR(10) NOT NULL,
    proxy_host VARCHAR(255) NOT NULL,
    proxy_port INT NOT NULL,
    timezone_id VARCHAR(100) DEFAULT 'America/New_York',
    locale_id VARCHAR(10) DEFAULT 'en-US',
    failure_count INT DEFAULT 0 CHECK (failure_count >= 0),
    current_status public.profile_status_enum DEFAULT 'idle',
    lease_expires_at TIMESTAMPTZ,
    last_used_at TIMESTAMPTZ DEFAULT NOW(),
    google_email VARCHAR(255) UNIQUE,
    google_password TEXT,
    recovery_email VARCHAR(255),
    session_cookies TEXT DEFAULT '',
    account_quarantine_reason TEXT,
    damru_device_profile VARCHAR(100) NOT NULL DEFAULT 'random'
);

CREATE INDEX IF NOT EXISTS idx_profiles_leasing
    ON public.automation_profiles (current_status, proxy_region, last_used_at)
    WHERE current_status = 'idle';

CREATE INDEX IF NOT EXISTS idx_profiles_leased_expiry
    ON public.automation_profiles (lease_expires_at)
    WHERE current_status = 'leased';

CREATE TABLE IF NOT EXISTS public.job_profile_leases (
    lease_id BIGSERIAL PRIMARY KEY,
    job_id VARCHAR(100) NOT NULL,
    profile_id VARCHAR(50) NOT NULL REFERENCES public.automation_profiles(profile_id) ON DELETE CASCADE,
    leased_at TIMESTAMPTZ DEFAULT NOW(),
    released_at TIMESTAMPTZ,
    execution_state public.execution_state_enum DEFAULT 'processing',
    CONSTRAINT chk_timing CHECK (
        (execution_state = 'processing' AND released_at IS NULL) OR
        (execution_state != 'processing' AND released_at IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_active_profile_lease
    ON public.job_profile_leases (profile_id)
    WHERE execution_state = 'processing';

CREATE UNIQUE INDEX IF NOT EXISTS idx_active_job_lease
    ON public.job_profile_leases (job_id)
    WHERE execution_state = 'processing';

CREATE TABLE IF NOT EXISTS public.framework_audit_logs (
    log_id BIGSERIAL PRIMARY KEY,
    job_id VARCHAR(100) NOT NULL,
    profile_id VARCHAR(50) NOT NULL,
    timestamp TIMESTAMPTZ DEFAULT NOW(),
    event_message TEXT NOT NULL,
    is_error BOOLEAN DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_job_id
    ON public.framework_audit_logs (job_id);

CREATE INDEX IF NOT EXISTS idx_audit_logs_profile_ts
    ON public.framework_audit_logs (profile_id, timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_timestamp
    ON public.framework_audit_logs (timestamp DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.automation_profiles TO cluster_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.job_profile_leases TO cluster_worker;
GRANT SELECT, INSERT, UPDATE ON public.framework_audit_logs TO cluster_worker;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO cluster_worker;

CREATE OR REPLACE FUNCTION public.notify_quarantine()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.current_status = 'quarantine'
       AND OLD.current_status IS DISTINCT FROM 'quarantine' THEN
        PERFORM pg_notify('quarantine_event', NEW.profile_id::text);
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_quarantine ON public.automation_profiles;
CREATE TRIGGER trg_quarantine
    AFTER UPDATE OF current_status ON public.automation_profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.notify_quarantine();