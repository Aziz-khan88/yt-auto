#!/bin/sh
set -eu

if [ -z "${DB_WORKER_PASSWORD:-}" ]; then
    echo "ERROR: DB_WORKER_PASSWORD is not set; refusing to initialize cluster_worker role." >&2
    exit 1
fi

psql -v ON_ERROR_STOP=1 \
    --username "$POSTGRES_USER" \
    --dbname "$POSTGRES_DB" \
    -v worker_pass="$DB_WORKER_PASSWORD" \
    -v db_name="$POSTGRES_DB" <<'EOSQL'
SELECT set_config('titan.worker_pass', :'worker_pass', false);

DO $$
DECLARE
    pw TEXT := current_setting('titan.worker_pass');
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cluster_worker') THEN
        EXECUTE format('CREATE ROLE cluster_worker WITH LOGIN PASSWORD %L', pw);
    ELSE
        EXECUTE format('ALTER ROLE cluster_worker WITH LOGIN PASSWORD %L', pw);
    END IF;
END
$$;

GRANT CONNECT ON DATABASE :"db_name" TO cluster_worker;
GRANT USAGE ON SCHEMA public TO cluster_worker;
EOSQL