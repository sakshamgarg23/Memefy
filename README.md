# Memeify

See it. Meme it. Share it.

## Run

    pnpm install --frozen-lockfile
    npm run dev          # local site, Fastify API, and PostgreSQL with file watching
    npm run build        # typecheck and build the website into dist-site/
    npm run preview      # preview the built website

Use Node.js 22.15 or newer. With Docker Desktop running, `npm run dev` starts PostgreSQL, applies migrations, and serves the app at `http://localhost:5173`. The startup terminal shows local email verification codes. [Local development and database options](docs/local-launch.md)

## Meme community website

Run `docker compose up --build -d` and open `http://127.0.0.1:8080`. The stack includes the React site, Fastify API, PostgreSQL, and an FFmpeg worker for uploaded media. [Local setup, data import, and launch checks](docs/local-launch.md)

The feed supports community filters, images, video, search, Moxies, comments, sharing, and account bookmarks. You can visit and browse as a guest. JPG, PNG, GIF, WebP, MP4, and WebM uploads can be up to 25 MB.

Visitor accounts run on PostgreSQL. Sign up with a verified mailbox and a password to receive a public username and a private sign-in ID. Existing members can verify their mailbox in Account settings. [Anonymous account setup and design](docs/anonymous-identity.md)

Open `/leaderboard` on the PostgreSQL-backed site for live weekly standings and the latest weekly and monthly winners. The browser polls every 10 seconds while visible. The SQLite guest preview displays the scoring rules. Apply migrations with `pnpm db:migrate` after building the platform.

### Verification email

Set these variables on the API service, or in the ignored root `.env` for Docker Compose.

| Variable | Value |
| --- | --- |
| `BREVO_SMTP_LOGIN` | The SMTP login shown in Brevo's SMTP settings |
| `BREVO_SMTP_KEY` | A Brevo SMTP key |
| `MEMEIFY_MAIL_FROM` | An email address configured as a sender in Brevo |

Memeify sends verification codes over `smtp-relay.brevo.com:587` using STARTTLS. With all three settings empty, visitors can browse and existing users can sign in. Signup and account verification require email delivery. [Brevo SMTP and sender setup](https://help.brevo.com/hc/en-us/articles/7924908994450-Send-transactional-emails-using-Brevo-SMTP)

Trending highlights posts from the past seven days with Moxies or comments. Ranking combines Moxies and comments with an age penalty so newer activity can surface. PostgreSQL returns paginated results and caches anonymous first pages for 10 seconds.

Focus mode in the navigation offers a daily two-hour scrolling reminder. It counts time while the site is visible and focused, saves progress in the browser, and resets at local midnight. At the limit it pauses videos, sounds an alarm when audio is available, and shows a dismissible break reminder with a randomly selected quote from `site/src/focus.ts`. Run `node --test site/test/focus.test.mjs` to check the daily counter.

## Admin dashboard

Open `/admin` on the running site. With `npm run dev`, the generated password is in `.memeify-data/dev/admin-password.txt`. The native API and Compose use `.memeify-data/admin-password.txt`. Set `MEMEIFY_ADMIN_PASSWORD` on the server to use your own password. On Vercel, add it as a Production environment variable and redeploy. Use 12 to 256 characters.

The dashboard shows the exact number of registered accounts and estimates traffic over the last two minutes and the last 24 hours. Use **Moderate posts** to search published posts, review reports, remove a post from Trending, or hide and restore it. The admin can also publish a meme to a community.

## Platform workspace

[Local launch guide](docs/local-launch.md) · [Long-term architecture](docs/architecture.md) · [Phase 1 implementation record](docs/phase-1.md)
