#!/bin/bash
# First boot only: everything that needs a superuser. Alembic does the rest as the owner.
#
#   carona_owner  runs migrations and owns every table, queue and function
#   carona_app    the API and the worker: DML granted table by table, never DDL (ADR 0011)
set -euo pipefail

: "${CARONA_OWNER_PASSWORD:?CARONA_OWNER_PASSWORD is required}"
: "${CARONA_APP_PASSWORD:?CARONA_APP_PASSWORD is required}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\getenv owner_password CARONA_OWNER_PASSWORD
\getenv app_password CARONA_APP_PASSWORD

CREATE ROLE carona_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT
  PASSWORD :'owner_password';
CREATE ROLE carona_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT
  PASSWORD :'app_password';

SELECT format('ALTER DATABASE %I OWNER TO carona_owner', current_database()) \gexec
ALTER SCHEMA public OWNER TO carona_owner;

CREATE EXTENSION postgis;
CREATE EXTENSION btree_gist;
CREATE EXTENSION pgmq;

-- By default PUBLIC may create temporary tables in the maintenance databases, and large
-- objects anywhere. (The app database itself is closed by the baseline migration.)
REVOKE CONNECT, TEMPORARY ON DATABASE postgres, template1 FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION lo_create(oid), lo_creat(integer), lo_from_bytea(oid, bytea)
  FROM PUBLIC;

-- The owner creates queues and passes on to the app only what the app needs.
GRANT USAGE, CREATE ON SCHEMA pgmq TO carona_owner WITH GRANT OPTION;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA pgmq
  TO carona_owner WITH GRANT OPTION;
SQL
