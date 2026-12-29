# Memeify product spec

## Product goal

Memeify is a short break people can open when they want a laugh or a lift. The home feed opens directly on memes and mixes photos with short clips. Visitors can browse and share as guests. The leaderboard gives people who submit good memes a reason to keep contributing.

## Launch scope

- Launch with a curated feed of image and video memes. Design the feed and media setup for an initial catalog of about 300 posts.
- Keep posts shareable through direct links. Prioritize a fast first load and smooth mobile video playback.
- Use Memeify's existing accounts, publishing, Moxies, bookmarks, and public profiles for the first leaderboard. The guest feed can launch before public submissions and the leaderboard are ready.
- Consider the five-meme break, personalized recommendations, and AI photo search after the core feed is live. Measure whether people return and, in early testing, ask whether the feed helped them feel a little better.

## Leaderboard

Add a **Leaderboard** entry to the main navigation. Show one live ranking of up to 20 creators for the current week, ordered by total points. Each row shows the creator's rank, public username linked to their profile, and total score, with a breakdown of Moxies and saves. Show the latest completed weekly and monthly winners on the same page. Guests can view the page. Signed-in creators with points can see their own rank even when they fall below the first 20.

A creator earns a one-time leaderboard unlock when one of their public, published image or video memes reaches 10 active Moxies from 10 other signed-in accounts. They start at zero points when the tenth Moxie unlocks eligibility. Publishing, the qualifying Moxies, and all earlier engagement earn zero points. An unlocked creator appears on the live board when they earn points in the period.

| Action after unlocking | Points | What counts |
| --- | --- | --- |
| **Moxie received** | +1 | Each new positive Moxie from another signed-in account on any of the creator's public, published memes, while the Moxie is active. |
| **Save received** | +2 | Each new bookmark from another signed-in account on any of the creator's public, published memes, while the bookmark is active. |

For example, the tenth Moxie opens the leaderboard at zero points. Four more Moxies and two saves after unlocking earn `4 × 1 + 2 × 2 = 8 points`.

### Ranking rules

- Weeks start Monday at midnight and months start on the first at midnight, using India Standard Time. Use the same point weights for both periods. Post-unlock engagement counts in both if its timestamp falls in both windows.
- At the close of each period, the creator with the most points wins. Equal scores share a rank, as in `1, 1, 3`. Creators tied for first share the win. A period with zero qualifying points has no winner.
- Count eligible posts while they are public and published. Unattributed starter posts and uploads still processing are ineligible. Hiding or removing a post drops its contributions from open periods.
- After unlocking, any of the creator's public memes can earn points from new engagement, including the qualifying meme and posts published before the unlock. The creator's unlock is stored on their account.
- For each viewer and post, the first occurrence of each action sets its scoring timestamp. Undoing the interaction removes its contribution from an open period. Restoring it counts at most once and uses its original timestamp. Self-interactions earn zero points.
- Use a stable account ID to order tied rows and show an empty state when nobody has scored.
- Public rows expose the creator's public handle, profile link, rank, total score, and aggregate breakdown. Voter identities, saver identities, and private sign-in IDs stay private.

### Data and API

- Use the existing account, post, Moxie, and bookmark data. At launch, initialize unlocks from existing account-backed Moxies with zero starting points. Record new engagement changes in the same transaction as the Moxie or bookmark write and retain the first occurrence of each viewer's action on a post. Keep the unlock event and its trigger in the same transaction so simultaneous interactions can be ordered correctly and the qualifying Moxie scores zero.
- Count active positive Moxies from other signed-in accounts per public, published post to detect the first unlock. Calculate period scores from actions first recorded strictly after the creator's unlock. Use the recorded state at the cutoff when calculating a completed period. Store completed weekly and monthly results by period start and end, with a unique key that makes saving the result safe to retry.
- Add `GET /api/leaderboard`. Return the current week's top 20, the signed-in viewer's rank and breakdown when they have points, and the latest completed weekly and monthly winners.
- Use account IDs for ownership, so a username change updates the displayed name without changing the score. Use URLs for public image and video files.

### Verification and live updates

New registrations require a ten-minute email code and a unique verified mailbox. The API stores a hash of the normalized mailbox and a hash of each single-use code. Gmail dot and plus aliases and the googlemail.com domain resolve to the same mailbox key. The database enforces uniqueness within the signup or linking transaction. Existing members keep their sign-in ID and verify in Account settings. New Moxies and saves require a verified session. An existing creator must verify to earn new points. Someone with several mailboxes can still control several accounts.

Each vote or bookmark commits with its scoring change. The API locks the post and uses a PostgreSQL transaction advisory lock to order ranking changes across replicas. Beta scoring writes share this short serialized section. Standings reads use an indexed scoring window. Guest responses share a two-second per-instance cache. The first scoring change, moderation change or board read after a cutoff settles outstanding periods, including empty weeks and months.

The visible board refreshes every ten seconds. Background tabs pause polling. Returning tabs refresh immediately. Connection failures show the last successful update and a retry control. The API returns the signed-in viewer's own standing in a private response.

## Hosting plan

Target ₹0 per month in hosting for the non-commercial beta, with a separate domain purchase budget under ₹200. Keep media within the R2 free allowances and monitor usage as the feed grows.

- **Vercel** serves the website and hosts the adapted API. While testing, use the provided Vercel link. When the domain is ready, use Cloudflare DNS to point the main hostname to Vercel and the media subdomain to R2.
- **Neon** hosts the PostgreSQL database for posts, accounts, reactions, bookmarks, and leaderboard queries.
- **Cloudflare R2** serves photos, clips, and thumbnails from a media subdomain such as `media.yourdomain.com`. Use prepared media for the first catalog. The existing FFmpeg upload worker needs its own runtime or an adapted processing flow before public video uploads open.

## Acceptance checks

- A guest can browse the feed, play a clip on mobile, open a shared post link, and view the leaderboard.
- A creator unlocks the leaderboard at zero points when any one of their public memes reaches 10 active Moxies from other signed-in accounts. Two memes with five Moxies each leave the creator below the per-meme threshold.
- Engagement before the unlock and the Moxie that triggers it score zero. Afterward, a new Moxie on the qualifying meme or any other public meme earns 1 point, and a new save earns 2 points. Hiding a post removes its engagement from open periods.
- Four post-unlock Moxies and two post-unlock saves produce 8 points. Self-interactions earn zero points, and repeatedly adding and removing the same interaction produces at most one contribution at its original timestamp.
- Weekly and monthly winners use their own calendar windows and the engagement active at each cutoff. A retry produces one stored result per period. Tied winners share first place.
- Tied accounts display the same rank, and a signed-in creator outside the top 20 can still see their own standing.
