# Feed performance work, 2 January 2027

The release preserves the existing ranking weights, unseen-first groups, 240-candidate sessions and 20-post pages. It is deployed through the existing GitHub/Vercel integration. Migration 0019 was applied to staging and production, including grants for the restricted runtime roles. The final measured frontend was f89e5ca. The later reaction-revision safeguard is a correctness fix for appending buffered pages.

## Measurements

The controlled browser comparison used Chrome 159 on the same Windows host, a fresh isolated browser context with an empty HTTP cache for each visit, 390 × 844 viewport at DPR 2, 4× CPU slowdown, 200,000 bytes/second download, 93,750 bytes/second upload and 150 ms latency. The first observation window was 12 seconds. Browser caching remained enabled after the cold start.

Both browser visits replayed the same 52 public posts in the same order, with a representative uploaded image first. Only the Home and pagination JSON responses were replayed to eliminate ranking randomness. Scripts, CSS, fonts, analytics and media were served by the live deployment. Consequently these browser timings isolate frontend/media behavior and exclude real Home API latency. API measurements used separate actual production requests, 30 samples per endpoint, with an initial warming request. They include the audit machine's real network round trip and are not subject to Chrome network emulation.

These are lab observations, not measurements from physical Android hardware or Indian carrier networks. The original exploratory live visit had a 4.51-second first-20-card time and 5.85-second LCP. The fixed-order comparison is the table below. Reruns showed meaningful network and rendering variance.

| Metric | Before | Final |
|---|---:|---:|
| First visible post media ready | 7.80 s | 4.75 s |
| First 20 card elements present | 3.89 s | 3.83 s |
| LCP at the end of the initial window | 10.68 s | 4.76 s |
| Cumulative layout shift during initial loading | 0.4232 | 0.00266 |
| Browser requests during initial window, including redirects | 63 | 27 |
| Image/media resource chains during initial window | 24 | 7 |
| Completed image/media transfer, including UI images | 1,247,524 bytes | 195,462 bytes |
| Slow animation-frame intervals over 32 ms during the 8-second scroll | 67 / 354 | 25 / 443 |
| Scroll animation-frame interval p95 | 50 ms | 33.3 ms |
| JS heap after the 52-card scroll, without forced GC | 10,749,944 bytes | 9,224,080 bytes |
| Warm Home API end-to-end p95, 30 requests | 178.5 ms | 270.5 ms |
| Warm pagination API end-to-end p95, 30 requests | 156.9 ms | 199.9 ms |
| Home server processing p95, from Server-Timing | Not collected | 29.9 ms |
| Pagination server processing p95 | Not collected | 4.1 ms |
| Home JSON size after decompression, sampled randomized page | 12,604 bytes | 15,214 bytes |
| Pagination JSON size after decompression | 9,091 bytes | 10,673 bytes |
| Initial JavaScript, local production build, gzip | 155.25 KB | About 150 KB |

The first-media observer counts a loaded post image or video frame that intersects the viewport. It excludes avatars and the startup placeholder. Card presence measures metadata rendering, not image decoding. Missing video-frame readiness during the final initial window is expected: videos below the visible first image remained deferred.

A separate optimized run recorded 373,181 initial media bytes, LCP 4.68 seconds, and 18 slow frame intervals out of 453. An earlier final run was slower, with 85 slow frames out of 336. The synthetic final run below recorded Home/pagination round-trip p95 of 198.5/193.6 ms and server-processing p95 of 8.2/4.4 ms. These variations support lower media transfer and much less layout shift, but do not establish consistently smooth 60 FPS or consistently achieved API round-trip targets.

The frame test issues the same 120-pixel scroll on each animation frame for eight seconds. Faster rendering therefore covers more distance. It is a stress test rather than a fixed-velocity gesture. Frame intervals are a jank proxy, not a hardware/GPU dropped-frame counter.

Field INP was not collected. The scripted guest interaction opened sign-in. Its longest recorded event duration was 368 ms before and 400 ms in the final primary run. Later events were 240 ms before and 56 ms after. These limited lab interactions do not demonstrate that INP meets 200 ms.

Production has only 52 published posts. To test memory at 100 and 240 cards without inserting production data, the stress fixture repeats their content under unique synthetic IDs and reuses the same media URLs. After reaching each count, the audit explicitly collects garbage and reads Chrome's JS heap metric.

| Synthetic checkpoint | Before | Final |
|---|---:|---:|
| Exactly 100 cards | 7,626,208 bytes | 6,990,596 bytes |
| Exactly 240 cards | 12,071,432 bytes | 12,765,212 bytes |

The final 240-card JS heap is slightly higher. Observer/state overhead and retained card DOM remain. These numbers exclude native video decoder, GPU and decoded-image memory and do not establish physical-device process-memory stability. Source buffers for distant videos are detached to reduce decoder/network retention.

## Bottlenecks and implementation

Previously, the first batch attached poster URLs to every video, browser lazy loading could fetch many images well beyond the viewport, images had no persisted dimensions, every card re-rendered when App state changed, and pagination began only near the footer. The fixed startup overlay also left the legal footer at the top of the underlying document until React mounted. The layout-shift attribution trace identified that footer as the dominant remaining shift.

The browser now renders metadata independently of media. It prioritizes the first media card, attaches distant image URLs only near the viewport, and warms the next three relevant images on a normal connection. The budget drops to one on slower connections and to zero with Save-Data or 2G. Distant video posters and video sources are deferred. Data-saving connections disable automatic video playback, while explicit playback remains available. Offscreen videos pause and distant video sources are detached.

One next-page request starts when approximately seven cards remain. Its response stays in memory until the append trigger or Load more action. It does not create DOM cards or impressions. A generation counter, shared in-flight promise and AbortController prevent duplicate/stale appends and cancel page requests when the feed changes. Buffers older than ten seconds are re-fetched before use. Appending preserves the existing order and deduplicates IDs.

PostCard is memoized with stable event dispatchers and comparisons of displayed reaction state. Updates to a post's vote, save or comment count change its card while other cards can bail out. Existing optimistic vote/save updates and rollback logic remain in use. Offscreen cards use content-visibility with remembered intrinsic height rather than a new virtualization framework, preserving variable-height cards, accessibility and impression targets. The bounded session still retains its DOM.

Home back navigation restores the session and scroll position from memory. A background visibility check removes newly hidden posts. Persistent cross-visit post-body caching was not introduced: preserving personalized no-store and avoiding stale moderated content took priority over an immediate cached preview after a full reload.

The startup placeholder uses the existing static mascot instead of the larger animation. Initial account resolution reuses the already completed account check. Sign-in, composer and leaderboard UI modules load on demand.

## Media delivery and ingestion

The bucket remains private. The path is browser → Moxio/Vercel visibility-check endpoint → short-lived signed R2 object URL. Vercel serves and compresses the frontend and API responses. Eligible inline video redirects retain the existing 20-second Vercel edge-cache policy. Image redirects remain no-store. Images and videos themselves retain private browser caching for 60 seconds, with signed URLs valid for at most five minutes. Inline signatures now use a stable one-minute signing bucket so equivalent image requests can reuse the browser cache.

This is not a public CDN cache of the media bytes. Private S3-compatible R2 delivery still requires an authorization redirect and another connection/round trip. No public bucket, Worker, Redis, CDN service or paid infrastructure was added. New visibility requests reject hidden media. Already issued signed URLs and existing browser caches expire within the existing bounded lifetimes; this is not immediate revocation of previously downloaded media.

Responsive WebP encoding runs in the existing background media-job system, never in Home/page requests. Outputs use widths up to 480, 800 and 1200 pixels, without upscaling, with quality 88. Encodings that would be larger than the original are omitted. Originals remain available for direct access and downloads. GIF animation is detected and preserved; sufficiently large animated GIF inputs are eligible for the existing fast-start MP4 processing path. No GIF conversion was needed in the measured production dataset.

Video transcoding retains the existing bounded-resolution H.264/AAC and +faststart settings. Newly generated posters are capped at 480 pixels. Width/height are saved by background ingestion. Native local-worker outputs also save dimensions. Existing published media received a bounded dimension backfill.

All 52 published posts now have dimensions. The 12 existing R2 images produced 32 additional files, totaling approximately 2.09 MB in the staging encoding test. Size checks later removed inefficient references from two posts without deleting their originals or generated files. Eleven posts currently use responsive variants, with 29 referenced files. Thirteen built-in static images retain their existing compressed files.

A paired direct-download check of the same images found, for example, 533,829-byte JPEG → 56,454-byte 800-pixel WebP, and 688,511-byte JPEG → 80,200-byte WebP. The 800-pixel-or-largest samples ranged approximately 44–133 KB before inefficient references were pruned. Very small originals are retained when cheaper. Direct network timings varied, so byte savings are the more reliable comparison.

## Database and backend

Read-only EXPLAIN ANALYZE on the expiring staging copy measured ranking queries between 0.132 and 2.395 ms for the current dataset. No ranking-query rewrite or speculative feed index was introduced. The existing candidate, impression and positive-vote indexes remain in place. A partial GIN index supports the new media-variant visibility lookup.

Reusable public category metadata has a five-second process-local cache with in-flight deduplication and failure eviction. Personalized responses retain no-store. Production responses were already Brotli-compressed, so another compression layer was not added. The existing Neon pooled runtime connection and two-connection Vercel pool remain. Server-Timing separates Home/page processing from network overhead.

Migration 0019 adds media_width, media_height and media_variants, the variant lookup index, and explicit column privileges for production and preview runtime roles. A production-role smoke check successfully ran signed-in ranking, page hydration and all new media reads. An impression write was tested inside a transaction and rolled back.

## Verification and files

The production build passed. Eight foundation/image tests, twelve database integration tests and twelve existing frontend tests passed. GitHub foundation and compose-smoke also passed for the main release; foundation includes background-video tests. Browser checks covered distant-media gating, predictive fetch without insertion, zero duplicate IDs, stable order and scroll restoration. A React commit inspection in the deployed frontend verified that simulated like/save updates rendered only the changed PostCard function. Reaction writes were intercepted for this test. Save-Data/2G checks confirmed disabled speculative pages and automatic video downloads. The image integration test covers retry after a partial write, orphan-output cleanup, variant publication and denied access after moderation.

Primary changed files are site/src/App.tsx, Post.tsx, feed-performance.ts, postVideoPlayback.ts, neon-auth.ts, community.ts, styles.css and site/index.html. Backend changes are apps/api/src/community.ts, posts.ts, cloud-video.ts, media-worker.ts, image-renditions.ts and r2.ts. Database changes are packages/database/src/index.ts, schema.ts, drizzle/0019_feed_media.sql and the migration journal. Tests are apps/api/test/image-renditions.test.mjs and media-images.test.mjs, with package test commands updated.

scripts/measure-feed.mjs provides repeatable measurements. scripts/optimize-feed-media.mjs defaults to a dry run, bounds manual backfill size, refuses to drain an existing pending queue and preserves originals. Generated raw measurements remain in the ignored .memeify-data/performance directory. Do not publish raw historic network captures, which may contain temporary signed object URLs.

## Limits and costs

No new service was purchased. Additional costs are ordinary R2 storage and requests for the generated variants and existing serverless compute for encoding on upload. Current added files are only about 2.1 MB; future cost depends on upload volume and the existing account's allowances. The staging branch expires automatically.

LCP remains above the 2.5-second target under the tested throttle. Identity restoration, bundle execution, fonts, analytics and the private-media redirect path remain startup costs. The main JavaScript bundle is still about 150 KB gzip. Warm client-observed API p95 remains above the targets despite low measured server-processing times. Scroll frame timing is inconsistent and cold sign-in interactions can exceed 200 ms. The next justified investigations are physical Android traces, field Web Vitals, analytics/main-thread attribution, connection overhead and a longer native-memory test. A public media CDN or full virtualization would require further evidence and explicit privacy/moderation design.

Implementation references include the browser guidance on [content visibility](https://web.dev/articles/content-visibility) and [image loading](https://web.dev/articles/browser-level-image-lazy-loading).
