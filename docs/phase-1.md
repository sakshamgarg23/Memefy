# Phase 1 · Platform foundation

[Target architecture, API contract, and roadmap](architecture.md)

This page records the original foundation. The current stack and import steps are in the [local launch guide](local-launch.md).

## What runs

The current community UI and its SQLite service run through the web workspace. The new Fastify API exposes health checks and a PostgreSQL-backed category catalog. The workspace uses pnpm and Turbo. CI builds the web app and API, runs the API tests, applies migrations twice against PostgreSQL, and exercises the Compose gateway.

| Path | Responsibility |
| --- | --- |
| `apps/web` | Builds and serves the current React/Vite site through a workspace package. |
| `apps/api` | Fastify server, Zod environment validation, Pino logging, request IDs, health checks and API tests. |
| `packages/database` | Drizzle schema, generated migration metadata, fixed catalog seed, connection pool and serialized migration runner. |
| `infrastructure/docker`, `infrastructure/nginx`, `docker-compose.yml` | Local deployment, database role bootstrap and same-origin gateway. |
| `.github/workflows/platform-ci.yml` | Build checks, API and PostgreSQL integration tests, and Compose smoke checks. |

The new health endpoint checks the migrated table with a bounded SQL query. Liveness reports the process state independently. PostgreSQL remains private to the Compose network and the host loopback port. The local app role owns its database and has no PostgreSQL superuser privilege. For a public deployment, provision distinct migration and runtime roles with least-privilege grants, protect the origin network, terminate TLS, and keep database and admin credentials in the deployment secret store.

Verified on Windows with PostgreSQL 17.12. Tests covered concurrent migrations, failed readiness before the migration, successful readiness afterward, and the PostgreSQL-backed category response. Docker Compose service references and mount paths passed static checks. The Compose runtime smoke check is configured in CI.

## Run with Docker Compose

Install Docker with Compose v2 and run these commands from the repository root.

```sh
docker compose up --build -d
docker compose ps
```

Open `http://localhost:8080/` for the site and `http://localhost:8080/admin` for the current admin. Verify `http://localhost:8080/health/live`, `http://localhost:8080/health/ready`, and `http://localhost:8080/api/v1/categories`.

The gateway routes versioned API requests and health checks to Fastify. Web requests and the current site's API go to the existing Node web service. Compose uses named volumes for PostgreSQL and the current web service's SQLite data and uploads. The Compose instance loads its own starter web catalog.

The defaults are for loopback development. Copy `.env.example` to `.env` if changing ports or credentials. Change `MEMEIFY_DB_PASSWORD` and update the corresponding passwords in `MEMEIFY_COMPOSE_DATABASE_URL` and `DATABASE_URL`. Percent-encode reserved characters in URLs. Role initialization runs only when the PostgreSQL volume is first created. Set `MEMEIFY_ADMIN_PASSWORD` in the Compose environment if you want to choose the admin password. Otherwise the web service generates it inside its named data volume.

For a later migration, rebuild and run the one-shot migrator:

```sh
docker compose build migrate
docker compose run --rm migrate
```

## Run with a host PostgreSQL server

Use Node 22.13+ and pnpm 11.24.0. Start a PostgreSQL database and give the local migration role permission to create schema objects in that database. Use a disposable database for integration tests.

```powershell
pnpm install --frozen-lockfile
pnpm build:platform
pnpm test:platform
$env:DATABASE_URL = 'postgresql://memeify:memeify_local_db@127.0.0.1:5432/memeify'
pnpm db:migrate
pnpm test:db
pnpm start:api
```

The API defaults to `http://127.0.0.1:4000`. Adjust the URL to match your local PostgreSQL installation. The existing site can still start with `npm run dev:site` and keeps its local `.memeify-data/` data. Use the Compose gateway to serve the two APIs under one origin.

Generate a schema revision with `pnpm --filter @memeify/database run generate --name <revision>`. Review the emitted SQL and commit its Drizzle metadata together. The migrator runs as a separate job and uses a session advisory lock and Drizzle's applied-migration journal.

## Backup and restore

The PostgreSQL dump covers the new platform database. The current web service's SQLite database and media have their own backup lifecycle. For a small local database, use a custom-format dump and restore into a fresh database to rehearse recovery.

```sh
docker compose exec -T postgres pg_dump -U memeify -d memeify --format=custom --file=/tmp/memeify.dump
docker compose cp postgres:/tmp/memeify.dump ./memeify.dump
docker compose exec -T postgres createdb -U postgres -O memeify memeify_restore
docker compose exec -T postgres pg_restore -U memeify -d memeify_restore --no-owner --exit-on-error /tmp/memeify.dump
```

For a restore on another Compose instance, copy `memeify.dump` into its PostgreSQL container first. Point a dedicated API instance at the restored database and verify its readiness and category catalog before replacing a running instance's database. Configure a backup retention policy and test restore time before committing to recovery targets.

## Phase boundary

PostgreSQL starts with the four category records used by the existing library. Account ownership, session behavior and migration of existing guest content belong to Phase 2. The asynchronous upload pipeline, Redis application caching, and realtime delivery follow their roadmap phases. The Compose image is a shared development build for the API, migration job, and web app. Production image minimization and rolling release procedures follow in Phase 8.
