#!/usr/bin/env bash
# Creates the cluster_worker PostgreSQL role with a password from the environment.
set -euo pipefail

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v worker_pass="$DB_WORKER_PASSWORD" <<-'EOSQL'
    SELECT format('CREATE ROLE cluster_worker WITH LOGIN PASSWORD %L', :'worker_pass')
    WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cluster_worker')
    \gexec
EOSQL
