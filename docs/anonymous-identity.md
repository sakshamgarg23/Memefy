# Anonymous accounts in Memeify

Visitors can browse the feed, the leaderboard and public profiles as guests. Registration verifies a mailbox with a single-use email code, asks for a password and generates both the public username and private sign-in ID. Existing members can verify in Account settings to give Moxies, save posts and earn leaderboard points.

## Run it locally

```powershell
docker compose up --build -d
docker compose ps
```

Open `http://127.0.0.1:8080`. Compose applies the account and leaderboard migrations and seeds the name pool before starting the API. Configure the Brevo SMTP credentials and sender for verification email delivery. For a native PostgreSQL setup, export the same mail settings if needed, set `DATABASE_URL` to your local instance and run the following from the workspace root. [Verification email settings](../README.md#verification-email)

```powershell
pnpm install --frozen-lockfile
pnpm build:platform
pnpm db:migrate
pnpm start:api
```

The native API serves the built site at `http://127.0.0.1:4000`. For frontend hot reload, set `MEMEIFY_DEV_API_URL=http://127.0.0.1:4000` in `.env` and run `npm run dev:site` in another terminal. Set `MEMEIFY_SECURE_COOKIES=1` when serving over HTTPS. See the launch guide for media worker and migration settings. [Local launch guide](local-launch.md)

To replenish the pool, extend the curated list or its combinations in [username-seed.ts](../packages/database/src/username-seed.ts), rebuild the database package with `pnpm --filter @memeify/database build` and rerun `pnpm db:migrate`. The seed keeps existing claims and prints the number of available names. When the pool is empty, registration returns a temporary error and existing accounts can still sign in.

## What to say in an interview

**What makes the identity anonymous?** The permanent account UUID links posts, comments, votes, and bookmarks. The public username is a changeable label. The private sign-in ID identifies the account at login, and the password verifies that login. The password is salted and hashed with scrypt. Once signed in, the browser holds an HTTP-only session cookie and PostgreSQL holds the corresponding token digest and expiry. People can see a user’s public activity, so that activity is pseudonymous and linked across posts. [OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) · [OWASP session management guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)

**What if two signups try to take the same name?** The database locks one available pool row per transaction with `FOR UPDATE SKIP LOCKED`. A concurrent transaction skips that row. Account creation, claiming the row, and saving the initial session commit together. A failure rolls them back together. PostgreSQL also enforces a unique index on `lower(handle)`, including during a rename. The availability endpoint gives early feedback and the unique index makes the final decision. [PostgreSQL row locking](https://www.postgresql.org/docs/current/sql-select.html#SQL-FOR-UPDATE-SHARE)

**What happens if someone retries a like?** A vote sets the account’s desired state for a post, and a comment like sets it for a comment. PostgreSQL identifies each reaction by its target and account UUID. That composite key turns repeated requests for the same like into one stored reaction.

**What stops a guest from calling the API directly?** The modal is for the user experience. The API resolves the session independently, requires it on writes, and takes the acting UUID from the session. It validates fields and limits writes per account. Public profile queries select an allowlist of fields. Comment text is rendered as text and GIF comments store provider identifiers.

## Data and compatibility

- The migration adds a private sign-in ID, the username pool, UUID ownership references on posts and comments, and the comment-likes table.
- Existing PostgreSQL accounts can use their former username as their sign-in ID. Proven upload ownership is migrated from the media job record. Historical posts and comments that only stored a display name keep their original byline.
- The SQLite preview supports guest browsing and admin publishing. The account-enabled site runs on PostgreSQL.
- New accounts have no email-based reset or other recovery flow. Save the private sign-in ID and password when registering.

## Verify it

Run `pnpm test:platform` for the API foundation suite and `pnpm test:db` with `DATABASE_URL` set to a disposable migrated PostgreSQL database. The integration suite checks anonymous reads, blocked guest writes, concurrent registrations and renames, uploads and ownership, repeated comment likes, public profile privacy, and login after a rename.
