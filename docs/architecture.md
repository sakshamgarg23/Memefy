# Memeify platform architecture

This document describes the target platform and its delivery sequence. Phase 1 adds the Fastify and PostgreSQL foundation alongside the existing Memeify site. The current SQLite site continues to serve its existing data until a verified import and cutover.

## 1. Platform layout

```mermaid
flowchart LR
    Browser["Browser · React, Vite, Tailwind"] --> Edge["Nginx · same-origin routing"]
    Edge --> Web["Web app · Router, Query, Zustand"]
    Edge --> API["Fastify · modular REST API"]
    Edge --> Socket["Socket.IO gateway"]
    API --> DB[("PostgreSQL · authoritative data")]
    API --> Cache[("Redis · cache and rate limits")]
    API -->|signs upload| Pending[("Private R2 · pending uploads")]
    Browser -->|presigned PUT| Pending
    DB -->|transactional outbox| Relay["Outbox relay"]
    Relay --> Queue[("Redis · BullMQ and pub/sub")]
    Queue --> Worker["Worker · Sharp and FFmpeg"]
    Pending --> Worker
    Worker --> Ready[("R2 · validated variants")]
    Worker --> DB
    Ready --> CDN["Cloudflare CDN"]
    CDN --> Browser
    Queue --> Socket
    Socket --> Browser
    API --> Obs["Pino, OpenTelemetry, Prometheus, Grafana"]
    Worker --> Obs
    Socket --> Obs
```

## 2. Components and ownership

| Component | Responsibility |
| --- | --- |
| Web | React Router owns routes. TanStack Query owns API reads, pagination, invalidation and optimistic updates. Zustand owns UI state such as composer drafts. Theme and display preferences can remain browser-local. |
| API | Fastify modules own identity, catalog, media authorization, social interactions, search, moderation and notifications. REST handlers validate input with Zod and use narrow repositories. API instances hold no durable user state. |
| Database | PostgreSQL and Drizzle own relations, transactions, indexes, sessions, moderation status and outbox records. Each API and worker process has a bounded connection pool. |
| Cache and rate limiting | Redis holds shared derived reads and limit counters. Queue Redis has a separate capacity and eviction policy before production traffic grows. |
| Storage and CDN | R2 holds private originals and renditions awaiting approval. Cloudflare serves approved versions through a publication path. Pending objects stay private and expire by lifecycle rule. |
| Worker | BullMQ coordinates image, video, notification, trending and cleanup work. Media pools have separate concurrency budgets. |
| Realtime | Socket.IO delivers targeted notifications and updates to authorized rooms. It reads the same sessions and durable notifications as the API. |
| Operations | Nginx routes same-origin traffic. CI runs builds and tests. Telemetry and load tests establish baselines before production cutover. |

## 3. Data model

```mermaid
erDiagram
    USERS ||--o{ SESSIONS : owns
    USERS ||--o{ MEMES : creates
    USERS ||--o{ REACTIONS : makes
    USERS ||--o{ COMMENTS : writes
    USERS ||--o{ BOOKMARKS : saves
    USERS ||--o{ NOTIFICATIONS : receives
    USERS ||--o{ UPLOAD_JOBS : requests
    USERS ||--o{ REPORTS : files
    CATEGORIES ||--o{ MEMES : groups
    MEMES ||--o{ MEDIA_ASSETS : has
    MEMES ||--o{ UPLOAD_JOBS : processes
    MEMES ||--o{ REACTIONS : receives
    MEMES ||--o{ COMMENTS : has
    MEMES ||--o{ BOOKMARKS : appears_in
    MEMES ||--o{ MEME_TAGS : labeled
    TAGS ||--o{ MEME_TAGS : labels
    MEMES ||--o{ REPORTS : receives
    MEMES ||--o| MEME_COUNTERS : summarizes
    MEMES o|..o{ OUTBOX_EVENTS : emits
```

| Table | Keys and access paths |
| --- | --- |
| `users`, `sessions` | Unique normalized email and handle. Session token digest is unique. Index by user and expiration for revocation and cleanup. |
| `categories`, `memes` | Unique category slug. Foreign keys to author and category. Index public posts by `(published_at DESC, id DESC)` and by `(category_id, published_at DESC, id DESC)`. Lifecycle state and deletion timestamp support moderation and tombstones. |
| `media_assets`, `upload_jobs` | Unique object key and unique rendition per meme and media revision. Write ownership, byte length, digest and processing status in the DB. Index the original digest by owner for duplicate checks. Unique `(owner_id, idempotency_key)` for upload authorization. |
| `reactions`, `bookmarks` | Unique `(user_id, meme_id)`. Index bookmarks by `(user_id, created_at DESC, meme_id)` and reactions by meme for reconciliation. |
| `comments` | Stable ID, meme and author foreign keys, and `(meme_id, created_at, id)` for replay and pagination. |
| `tags`, `meme_tags` | Unique normalized tag slug. Composite primary key on the join table and a reverse index for tag filtering. |
| `notifications` | Recipient and recipient-local sequence are unique. Store a minimal event payload, read timestamp and creation timestamp. Advance the sequence under a per-recipient lock in the transaction that appends the notification. |
| `reports` | Reporter and target keys, status and creation timestamp. An open-report constraint prevents repeat submissions by the same account for the same target. |
| `meme_counters`, `outbox_events` | One counter row per meme. Outbox rows have immutable event IDs, a unique idempotency key per logical event, retry state and an index of undispatched rows. The outbox aggregate ID supports multiple event types and can reference a deleted aggregate. |

Use normalized relations for correct ownership and uniqueness. Persisted counters make feed reads cheaper and can be repaired from authoritative reactions and comments. Views are rate-limited and aggregated asynchronously because they have weaker freshness requirements. Feed caches are disposable. Commit state changes and their outbox records in one transaction.

Maintain a PostgreSQL full-text document from the title, caption and published tags, backed by a GIN index. Use query-bound opaque cursors. Latest order is `(published_at, id)`. Trending order uses a ranking revision and `(score, id)` to keep pagination stable between ranking runs.

## 4. HTTP API contract

Only the three Phase 1 routes in the first section are available in the new API. The existing site has its current API while the later routes are built.

| Method and path | Access and behavior |
| --- | --- |
| `GET /health/live` | Process liveness. Returns `200` without accessing PostgreSQL. |
| `GET /health/ready` | Returns `200` after a bounded query of the migrated categories table, or `503` if the dependency cannot serve requests. |
| `GET /api/v1/categories` | Returns an ordered list of category IDs, names and descriptions. |
| `POST /api/v1/auth/register`, `/login`, `/logout` | Create account, establish session, or revoke session. Session-changing requests use CSRF checks and stricter limits. |
| `GET /api/v1/me`, `PATCH /api/v1/me`, `GET /api/v1/users/:handle` | Current account, profile update and public profile. Sensitive account changes require fresh authentication. |
| `GET /api/v1/memes`, `GET /api/v1/memes/:id`, `GET /api/v1/search` | Public or viewer-filtered reads. Feed accepts order, category, tag and cursor. Search accepts a bounded query and cursor. |
| `POST /api/v1/uploads`, `POST /api/v1/uploads/:id/complete`, `GET /api/v1/uploads/:id` | Authorize upload, finalize and check status. Caller owns the upload. Same completion can be submitted again safely. |
| `PATCH /api/v1/memes/:id`, `DELETE /api/v1/memes/:id` | Owner or moderator edits metadata per role and removes publication. |
| `PUT /api/v1/memes/:id/reaction`, `DELETE /api/v1/memes/:id/reaction` | Set or remove the caller’s reaction with idempotent semantics. |
| `GET /api/v1/memes/:id/comments`, `POST /api/v1/memes/:id/comments`, `DELETE /api/v1/comments/:id` | Page, create and delete comments with visibility and ownership checks. |
| `PUT /api/v1/memes/:id/bookmark`, `DELETE /api/v1/memes/:id/bookmark`, `GET /api/v1/me/bookmarks` | Idempotent bookmark writes and a private paged list. |
| `POST /api/v1/memes/:id/views`, `POST /api/v1/memes/:id/reports` | Record qualified views or send a report. Apply rate limits and deduplication. |
| `GET /api/v1/me/notifications`, `PATCH /api/v1/me/notifications/:id` | Recover notifications after a sequence and mark an owned notification as read. |
| `GET /api/v1/admin/reports`, `PATCH /api/v1/admin/reports/:id` | Moderator queue and audited disposition. |

Collection responses use an item array and an optional next cursor. Use `400` for validation failures, `401` for no session, `403` for forbidden actions, `404` for absent or private subjects, `409` for conflicting state, `413` for oversize requests, `429` with `Retry-After` for limits, and `503` for temporarily unavailable dependencies. Include a request ID for diagnosing failures.

## 5. Media upload and publication

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as API
    participant D as PostgreSQL
    participant P as Private R2
    participant Q as Outbox and BullMQ
    participant W as Media worker
    participant C as Private rendition storage
    B->>A: Reserve bytes and authorize upload
    A->>D: Verify permission and reserve quota
    A-->>B: Upload ID and short-lived presigned PUT
    B->>P: Upload directly
    B->>A: Complete upload
    A->>P: HEAD pending key
    A->>D: Store object identity and enqueue outbox event
    A-->>B: 202 Accepted with processing status
    D->>Q: Relay dispatches persisted event
    Q->>W: Retryable job keyed by upload and revision
    W->>P: Conditional GET and capped streaming read
    W->>W: Validate bytes, size, duration and digest
    W->>C: Upload validated renditions for review
    W->>D: Commit ready assets, moderation state and notification event
    D-->>B: Ready notice via realtime or REST
```

Reserve quota before signing. Use a random key tied to an owner and upload row, a short expiry and an exact size constraint where supported end to end. Check the expected size again at HEAD and enforce independent byte and decode limits while reading. Bind the worker to the verified object using its ETag and a conditional read. Treat client metadata as a hint. Detect formats from bytes and decode them under resource limits. Generate picture thumbnails, animated GIF renditions and video posters. Run codecs with fixed arguments, timeouts and scratch quotas.

Repeat completion with the same established object identity returns the existing state. Claim transitions atomically. Store SHA-256 of verified originals and use a tenant-scoped uniqueness constraint where deduplication saves storage. Allocate deterministic rendition keys per media revision. A worker retry can reconcile already written objects. The publisher commits the moderation decision before granting CDN origin access and linking the rendition. Cleanup releases expired reservations, deletes abandoned objects and reconciles unreferenced renditions after a grace period.

## 6. WebSocket event flow

```mermaid
sequenceDiagram
    participant U as Client
    participant S as Socket.IO node
    participant A as REST API
    participant D as PostgreSQL
    participant R as Redis adapter
    U->>S: Connect with session cookie
    S->>D: Validate session and room permissions
    S-->>U: Subscribe to the user's room
    U->>A: Recover notifications after last stored sequence
    A->>D: Read authorized notifications
    A-->>U: Ordered notifications
    D->>R: Outbox relay publishes committed update
    R->>S: Route to the authorized user or meme room
    S-->>U: Notification or comment event
    U->>U: Deduplicate by ID and advance contiguous sequence
```

Validate socket message shapes and cap joins per user. Check meme visibility at join and on moderation changes. Deliver comment updates only to clients viewing the relevant room. REST handles mutations and reconnect recovery. A Redis adapter outage interrupts live delivery; notifications remain available in PostgreSQL.

## 7. Caching strategy

| Layer | Cache | Consistency |
| --- | --- | --- |
| Browser | Hashed static assets, published media, and short-lived TanStack Query reads. Use conditional requests for public metadata. | Invalidate affected client queries after a write. Keep sessions, private admin responses, upload URLs and personal notification reads out of shared caches. |
| CDN | Versioned, published image and video variants, including range responses as supported by the CDN. | Publish new versions at new keys. Purge withdrawn URLs and prevent further origin fetches. Keep the browser TTL consistent with removal requirements. |
| Redis | Public cards, ranking versions, aggregate counts and expensive popular query slices. | Cache-aside with bounded TTL and jitter. Apply post-commit invalidation through the outbox. Version visibility-sensitive keys and compare versions before filling to limit stale resurrection. |
| PostgreSQL | Authoritative records and indexed query paths. | A Redis miss goes to PostgreSQL subject to connection and concurrency budgets. Session, ownership and visibility decisions use authoritative state. |

Start with 30–90 seconds for public metadata and 30–60 seconds for ranking lists, with randomized additions bounded by the freshness objective. Use a short per-key fill lease, wait briefly with jitter on contenders, and bound database fallback concurrency. Serve briefly stale public results only where revocation constraints permit. Cap cache memory and use an eviction policy suitable for derived records. Use dedicated no-eviction capacity for BullMQ data.

## 8. Rate limiting and backpressure

Use an atomic Redis token bucket per trusted client IP, account and route group. Set the proxy trust configuration to known reverse proxies. Bucket TTLs reclaim idle keys. Exhausted buckets return `429`, `Retry-After` and a request ID. Starting policy for measurement is 120 public API requests per IP per minute, 300 authenticated reads per user per minute, five login attempts per account/IP pair per ten minutes, and three upload authorizations per user per minute. Add a durable storage reservation and concurrent job quota for uploads. Protect WebSocket handshakes and room joins with separate budgets.

If Redis is unavailable, fail closed for login and upload authorization with a bounded `503`. Allow cacheable public reads through a conservative per-process concurrency guard while measuring degradation. Start with database acquisition and statement deadlines, queue admission limits and graceful termination. Add circuit breakers where failure measurements justify them.

## 9. Jobs, retries and recovery

An outbox relay claims batched rows using short transactions with `FOR UPDATE SKIP LOCKED`, then dispatches using stable job IDs. Persist completion state in PostgreSQL since queue retries and relay crashes can duplicate delivery. Handlers check input revisions and commit resulting state before acknowledgment. Media, rankings, notifications and cleanup have independent queue budgets. Use bounded exponential backoff and keep exhausted jobs for investigation. Replay uses the original logical ID or an explicit superseding revision.

Worker shutdown stops taking new work and drains bounded in-flight jobs. Monitor oldest job age, waiting depth, failed jobs and processing latency. Upload availability, view totals and trending order can lag. Ownership, quota reservations, reactions and moderation decisions need transactional consistency.

## 10. Capacity and reliability

| Assumption | 10,000 DAU | 100,000 DAU |
| --- | ---: | ---: |
| Media views at 50 per person per day | 500,000/day | 5,000,000/day |
| Average media requests per second | 5.8 | 57.9 |
| Peak at 10× the average | 58/s | 579/s |
| Viewer delivery at 0.8 MB per view | 400 GB/day | 4 TB/day |
| Origin bytes at 95% CDN byte hit rate | 20 GB/day | 200 GB/day |

The weighted transfer uses 80% images at 0.25 MB and 20% clips at 3 MB. These figures exclude retries and repeats inside a single media play. At 2% of people uploading one 10 MB original per day, incoming originals total 2 GB/day initially. Size video worker pools from measured queue arrival rate times processing time, with extra concurrency for bursts. CDN byte hit rate, cache-miss DB latency, connection-pool wait and transcode CPU determine where to scale.

Start on one small deployment with a separate storage service and bounded database/worker capacity. Before scaling replicas, budget all API, worker and migration pools against the PostgreSQL connection limit. Measure read and upload profiles independently with k6. Use managed database backups or encrypted offsite base backups plus WAL archiving according to the recovery target. Practice a restore to a new instance. Introduce additional instances and failover only after rehearsing state recovery and traffic routing.

## 11. Security and observability

| Threat | Control |
| --- | --- |
| Account takeover and credential abuse | Use Argon2id password hashing, short-lived revocable opaque sessions and stricter login limits. Store token digests and rotate on privilege changes. |
| CSRF and cross-origin use | Keep credentialed APIs same-origin. Use secure HTTP-only cookies, explicit origin checks and CSRF tokens on cookie-authenticated writes. |
| Injection, XSS and access violations | Use parameterized queries, strict request schemas, escaped rendering and restrictive browser headers. Check ownership, role and visibility on every object operation. |
| Malicious media and quota abuse | Use short-lived scoped upload permissions, bounded storage reservations, private quarantine, verified bytes and constrained codecs. Rate-limit reports and leave an audit trail for moderator decisions. |
| Replay and duplicate effects | Scope idempotency keys to the actor and operation, enforce database uniqueness and make worker side effects repeatable. |
| Dependency failures and operational error | Fail closed for sensitive operations, give public reads bounded fallback, use health checks and practice restore and rollback. Protect credentials in the deployment environment and redact cookie, auth and connection values from logs. |

Start with request IDs and JSON logs. Later add OpenTelemetry traces across API, DB, Redis and job boundaries. Export request throughput, status, p50/p95/p99 durations, database and pool waits, cache hit rate, Redis memory, queue depth/age, media duration and active sockets. Initial investigation thresholds are a 5xx rate above 1% for five minutes, read p95 above 300 ms for ten minutes, queue oldest age above two minutes and Redis memory above 80% of its configured cap. Tune after observing real workload and avoid logging tokens or presigned URLs.

## 12. Roadmap and decision records

| Phase | Deliverable and verification |
| --- | --- |
| 1 · Foundation | pnpm/Turbo workspace, TypeScript Fastify app, Drizzle migration and pooling, Docker Compose, health checks and CI. Verify liveness, readiness and category persistence against PostgreSQL. |
| 2 · Core platform | Accounts, roles, sessions, catalog metadata, indexed feeds and full-text search. Adopt React Router, Tailwind, TanStack Query and Zustand at the new web/API boundary. Test access control, cursor stability and migration from the current site's records. |
| 3 · Media | R2 presigned uploads, private staging, BullMQ, Sharp and FFmpeg. Test quota limits, payload verification, replay, abandoned uploads and rendition publication. |
| 4 · Performance | Redis cache-aside, shared rate limiting and query measurements. Test invalidation races, leases, expiry and Redis failure. |
| 5 · Social | Reactions, comments, bookmarks, qualified views, notifications and trending. Test concurrent votes, repeated writes and counter reconciliation. |
| 6 · Realtime | Socket.IO, Redis adapter, room authorization and reconnect recovery. Test multiple instances and dropped connections. |
| 7 · Reliability | Prometheus, Grafana, OTel, error alerts, backup drills, browser tests and k6. Measure bottlenecks and publish repeatable results. |
| 8 · Deployment | Production Nginx/load balancing, rolling changes, migration cutover and horizontal scaling. Verify recovery procedures and load targets before declaring capacity. |

- **ADR 1 · Modular monolith.** Keep domain requests and transactions in one API. Separate media execution and socket connection management because their scaling and deployment profiles differ.
- **ADR 2 · PostgreSQL owns state.** Use database constraints and an outbox for durable changes. The app can reconstruct derived data and tolerate duplicate delivery.
- **ADR 3 · Storage owns large transfers.** Object storage receives uploads and the CDN serves validated renditions. The API verifies authorization and state transitions.
- **ADR 4 · Incremental cutover.** Retain the current site while building the versioned platform API. Decide how to map legacy guest ownership, verify migrated counts and media digests on a copy, and rehearse rollback before switching reads.
