DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cluster_worker') THEN
        RAISE EXCEPTION 'Migration failure: cluster_worker role must be created first.';
    END IF;
END $$;

CREATE TYPE public.profile_status_enum AS ENUM ('idle', 'leased', 'quarantine');
CREATE TYPE public.execution_state_enum AS ENUM ('processing', 'completed', 'failed', 'zombie_reaped', 'cancelled');

CREATE TABLE public.automation_profiles (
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
    google_password VARCHAR(255),
    recovery_email VARCHAR(255),
    session_cookies TEXT DEFAULT '',
    account_quarantine_reason TEXT,
    damru_device_profile VARCHAR(100) NOT NULL DEFAULT 'random'
);
CREATE INDEX idx_profiles_leasing ON automation_profiles(current_status, proxy_region, lease_expires_at) WHERE current_status = 'idle';

CREATE TABLE public.job_profile_leases (
    lease_id BIGSERIAL PRIMARY KEY,
    job_id VARCHAR(100) NOT NULL,
    profile_id VARCHAR(50) NOT NULL REFERENCES automation_profiles(profile_id) ON DELETE CASCADE,
    leased_at TIMESTAMPTZ DEFAULT NOW(),
    released_at TIMESTAMPTZ,
    execution_state public.execution_state_enum DEFAULT 'processing',
    CONSTRAINT chk_timing CHECK (
        (execution_state = 'processing' AND released_at IS NULL) OR
        (execution_state != 'processing' AND released_at IS NOT NULL)
    )
);
CREATE UNIQUE INDEX idx_active_profile_lease ON job_profile_leases(profile_id) WHERE execution_state = 'processing';
CREATE UNIQUE INDEX idx_active_job_lease ON job_profile_leases(job_id) WHERE execution_state = 'processing';

CREATE TABLE public.framework_audit_logs (
    log_id BIGSERIAL PRIMARY KEY,
    job_id VARCHAR(100) NOT NULL,
    profile_id VARCHAR(50) NOT NULL,
    timestamp TIMESTAMPTZ DEFAULT NOW(),
    event_message TEXT NOT NULL,
    is_error BOOLEAN DEFAULT FALSE
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.automation_profiles TO cluster_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.job_profile_leases TO cluster_worker;
GRANT SELECT, INSERT, UPDATE ON public.framework_audit_logs TO cluster_worker;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO cluster_worker;

CREATE OR REPLACE FUNCTION notify_quarantine() RETURNS TRIGGER AS $$
BEGIN
    IF NEW.current_status = 'quarantine' AND OLD.current_status != 'quarantine' THEN
        PERFORM pg_notify('quarantine_event', NEW.profile_id::text);
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_quarantine AFTER UPDATE ON automation_profiles FOR EACH ROW EXECUTE FUNCTION notify_quarantine();
