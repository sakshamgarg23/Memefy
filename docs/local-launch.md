# Memeify local launch

## Develop locally

With Docker Desktop running, use `pnpm install --frozen-lockfile` once and `npm run dev` to start the app at `http://localhost:5173`. This starts PostgreSQL, applies migrations, and watches React, the Fastify API, and the database package for code changes. Restart `npm run dev` after adding a database migration.

Sign up with a test email address and use the verification code printed in the startup terminal. Local uploads are stored in the ignored `.memeify-data/dev` directory. To use an existing local PostgreSQL server, set `MEMEIFY_DEV_DATABASE_URL` in `.env.development.local`. Use `npm run dev -- --host` to test on a phone on the same private network and open the Network URL shown by Vite.

For the hosted Google OAuth flow and R2 integration, use a configured Preview. Everyday changes to the feed, profiles, uploads, moderation, and leaderboard can be checked locally.

## Run the production-style stack locally

Use Docker Compose v2 from the repository root.

```powershell
docker compose up --build -d
docker compose ps
```

Open `http://127.0.0.1:8080` for the feed and `http://127.0.0.1:8080/admin` for the admin dashboard. Set `MEMEIFY_ADMIN_PASSWORD` in `.env` to choose the admin password before startup. With the generated password, retrieve it locally using `docker compose exec api cat /workspace/.memeify-data/admin-password.txt`.

For native development, install Node.js 22.13 or newer, pnpm 11.24, PostgreSQL, and FFmpeg. Set `DATABASE_URL` to a writable local database. Run `pnpm install --frozen-lockfile`, `pnpm build:platform`, and `pnpm db:migrate`. Start `pnpm start:api` with `MEMEIFY_PROCESS_MEDIA=1` and start `pnpm start:worker` in a second shell with the same database and data directory. The API defaults to `http://127.0.0.1:4000`. Set `MEMEIFY_FFMPEG_PATH` if FFmpeg is unavailable on `PATH`.

The older SQLite site is available through `npm run dev:legacy` for guest browsing and admin publishing. Keep a copy of its `.memeify-data` directory for the import. [Anonymous accounts and local setup](anonymous-identity.md)

For Neon, set `DATABASE_URL` to the pooled URL and `DATABASE_URL_UNPOOLED` to the direct URL in the ignored root `.env`. At the project root, run `pnpm build:platform`, `pnpm db:migrate`, and `pnpm start:api`. The API uses the pooler and migrations use the direct connection for the session advisory lock. If the URLs are exported in the shell, they take precedence over `.env`. [Neon connection pooling](https://neon.com/docs/connect/connection-pooling)

Set `KLIPY_APP_KEY` in the ignored `.env` file to enable the GIF picker in comments. Use a KLIPY key authorized for a browser integration with ads disabled in the Partner Panel. The browser receives this app key and loads GIFs directly from KLIPY. Memeify stores the GIF identifier in each comment. Apply migrations before starting the updated PostgreSQL API. [KLIPY setup and limits](https://docs.klipy.com/)

## Import an existing SQLite library

Stop posting to the old site and back up its `.memeify-data` directory with its SQLite files and uploads. Use the import before opening the new site for writes. The import preserves post IDs, comments, votes, upload paths, and displayed author names. Old guest identities do not become sign-in accounts.

For a native PostgreSQL setup, apply migrations and run `pnpm db:import-community /path/to/legacy-data`. Without the path argument, the script reads `.memeify-data` in the repository. `MEMEIFY_DATA_DIR` controls the destination media directory.

For Compose, start the database, run migrations, and mount a copy of the legacy data into a one-off API container.

```powershell
docker compose up -d postgres
docker compose run --rm migrate
$legacy = (Resolve-Path .memeify-data).Path
docker compose run --rm --no-deps -v "${legacy}:/legacy:ro" api node scripts/import-community.mjs /legacy
docker compose up -d
```

Verify old posts and uploaded media before opening registration. Record counts from the import output so you can compare them to the source.

## How requests flow

Nginx forwards the site and API to Fastify. PostgreSQL stores accounts, posts, comments, and active uploads. The feed reads 20 posts at a time from indexed queries. Fastify shares anonymous first pages for 10 seconds and keeps account-specific results private. The video player requests bytes as needed and pauses when scrolled away.

The API validates uploaded media and puts it in a pending queue. The FFmpeg worker prepares images, MP4 clips, and video posters, then publishes the post. It retries failed jobs once. Clip renditions use the first 60 seconds and GIFs the first 15 seconds. Docker Compose keeps PostgreSQL and media in persistent local volumes.

On Vercel, images continue to publish directly. R2 videos are queued in PostgreSQL and processed after the upload response. The background task publishes a fast-start MP4 and JPEG poster together and keeps the private original. Apply migration `0012_cloud_video_jobs` before deploying and set the Vercel `CRON_SECRET` environment variable to enable daily recovery for interrupted jobs. After deployment, use **Optimize older videos** in `/admin` to queue existing R2 videos without thumbnails. Existing posts stay visible while they are processed.

## Verify the release

Run `pnpm test:platform` after a build. Run `pnpm test:db` against a disposable migrated PostgreSQL database. Run the feed check against your own local or staging server.

Run `pnpm --filter @memeify/api test:media` against the same disposable database with FFmpeg on `PATH` to exercise the cloud video queue, renditions, retries, and older uploads against simulated R2 storage.

```powershell
node scripts/load-feed.mjs http://127.0.0.1:8080 50 15
node scripts/load-feed.mjs http://127.0.0.1:8080 100 15
```

The check measures median, p95, p99, errors, and request rate across feed, pagination, filter, and search reads. It fails above 300 ms p95 or 1% errors. Check video start times and upload processing separately on the deployment host and with its media delivery configuration.

On the Windows development machine, the loopback check against PostgreSQL 17 and 5,000 synthetic posts measured 143 ms p95 at 50 concurrent clients and 252 ms p95 at 100. Both eight-second runs completed with zero errors. These measurements cover API feed reads on the development machine.

For a small installation, make periodic PostgreSQL dumps and media backups. Pause writes and drain the media queue when taking a coordinated backup. Practice restoring the dump and media into a separate instance. [PostgreSQL dump and restore commands](phase-1.md#backup-and-restore)

Before a public launch, configure HTTPS and secure cookies, deployment secrets, shared or durable media storage, off-host backup retention, and CDN rules that allow moderated media to be withdrawn. Recheck performance on the selected host. The local build uses disk-backed media and does not require a Cloudflare R2 account or Redis.
