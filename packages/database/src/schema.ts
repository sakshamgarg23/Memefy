import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex, uuid, varchar, type AnyPgColumn } from 'drizzle-orm/pg-core';

export const categories = pgTable('categories', {
  id: varchar('id', { length: 48 }).primaryKey(),
  name: varchar('name', { length: 80 }).notNull(),
  description: text('description').notNull().default(''),
  rules: text('rules').notNull().default(''),
  avatar: text('avatar'),
  ownerAccount: uuid('owner_account').references(() => accounts.id, { onDelete: 'set null' }),
  displayOrder: smallint('display_order').notNull().default(0),
}, (table) => [
  check('categories_id_format', sql`${table.id} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
  check('categories_name_nonempty', sql`length(trim(${table.name})) > 0`),
  check('categories_display_order_nonnegative', sql`${table.displayOrder} >= 0`),
  index('categories_owner_account').on(table.ownerAccount).where(sql`${table.ownerAccount} is not null`),
  check('categories_avatar_check', sql`${table.avatar} ~ '^(sticker:[a-z-]{1,32}|photo:[a-f0-9-]{36})$'`),
  uniqueIndex('categories_photo_avatar').on(table.avatar).where(sql`${table.avatar} like 'photo:%'`),
]);

const time = (name: string) => bigint(name, { mode: 'number' });

export const accounts = pgTable('accounts', {
  id: uuid('id').primaryKey(),
  handle: varchar('handle', { length: 28 }).notNull(),
  password: text('password'),
  mailboxKey: text('mailbox_key').unique(),
  boardUnlocked: boolean('board_unlocked').notNull().default(false),
  loginId: varchar('login_id', { length: 40 }).unique(),
  neonAuthId: text('neon_auth_id').unique(),
  googleAuthId: text('google_auth_id').unique(),
  usernameChangeAfter: time('username_change_after'),
  avatarId: bigint('avatar_id', { mode: 'bigint' }).generatedAlwaysAsIdentity().unique(),
}, (t) => [uniqueIndex('accounts_handle_lower').on(sql`lower(${t.handle})`)]);

export const usernamePool = pgTable('username_pool', {
  key: varchar('key', { length: 28 }).primaryKey(),
  handle: varchar('handle', { length: 28 }).notNull(),
  reservedFor: uuid('reserved_for').references(() => accounts.id, { onDelete: 'set null' }),
  claimed: boolean('claimed').notNull().default(false),
}, (t) => [check('username_pool_normalized', sql`${t.key} = lower(${t.handle})`)]);

export const sessions = pgTable('sessions', {
  digest: text('digest').primaryKey(),
  account: uuid('account').references(() => accounts.id, { onDelete: 'cascade' }),
  expiresAt: time('expires_at').notNull(),
}, (t) => [index('sessions_expiry').on(t.expiresAt)]);

export const posts = pgTable('posts', {
  id: varchar('id', { length: 96 }).primaryKey(),
  title: text('title').notNull(),
  community: varchar('community', { length: 48 }).notNull().references(() => categories.id),
  author: text('author').notNull(),
  authorAccount: uuid('author_account').references(() => accounts.id, { onDelete: 'set null' }),
  body: text('body').notNull(),
  kind: text('kind').notNull(),
  media: text('media').notNull(),
  poster: text('poster'),
  mediaWidth: integer('media_width'),
  mediaHeight: integer('media_height'),
  mediaVariants: jsonb('media_variants').notNull().default([]),
  alt: text('alt').notNull(),
  tags: text('tags').notNull(),
  createdAt: time('created_at').notNull(),
  hiddenAt: time('hidden_at'),
  communityRemovalReason: text('community_removal_reason'),
  trendingExcludedAt: time('trending_excluded_at'),
  published: boolean('published').notNull().default(true),
  score: integer('score').notNull().default(0),
  commentCount: integer('comment_count').notNull().default(0),
}, (t) => [
  check('posts_kind', sql`${t.kind} in ('image', 'video') or
    (${t.kind} = 'text' and ${t.media} = '' and ${t.poster} is null and ${t.alt} = '')`),
  index('posts_latest').on(t.createdAt.desc(), t.id.desc()).where(sql`${t.hiddenAt} is null and ${t.published}`),
  index('posts_community_latest').on(t.community, t.createdAt.desc(), t.id.desc()).where(sql`${t.hiddenAt} is null and ${t.published}`),
  index('posts_top').on(t.score.desc(), t.createdAt.desc(), t.id.desc()).where(sql`${t.hiddenAt} is null and ${t.published}`),
  index('posts_video_latest').on(t.createdAt.desc(), t.id.desc()).where(sql`${t.hiddenAt} is null and ${t.published} and ${t.kind} = 'video'`),
  index('posts_media').on(t.media).where(sql`${t.hiddenAt} is null and ${t.published}`),
  index('posts_author_account').on(t.authorAccount, t.createdAt.desc(), t.id.desc()).where(sql`${t.published} and ${t.hiddenAt} is null`),
  index('posts_poster').on(t.poster).where(sql`${t.hiddenAt} is null and ${t.published} and ${t.poster} is not null`),
  index('posts_media_variants').using('gin', t.mediaVariants).where(sql`${t.published} and ${t.hiddenAt} is null`),
  index('posts_search').using('gin', sql`to_tsvector('simple', ${t.title} || ' ' || ${t.body} || ' ' || ${t.alt} || ' ' || ${t.tags} || ' ' || ${t.author})`),
]);

export const votes = pgTable('votes', {
  post: varchar('post', { length: 96 }).notNull().references(() => posts.id, { onDelete: 'cascade' }),
  visitor: uuid('visitor').notNull(),
  value: smallint('value').notNull(),
}, (t) => [primaryKey({ columns: [t.post, t.visitor] }), check('votes_value', sql`${t.value} in (-1, 1)`),
  index('votes_positive_visitor').on(t.visitor, t.post).where(sql`${t.value} = 1`)]);

export const postImpressions = pgTable('post_impressions', {
  account: uuid('account').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  post: varchar('post', { length: 96 }).notNull().references(() => posts.id, { onDelete: 'cascade' }),
  viewedAt: time('viewed_at').notNull(),
}, (t) => [
  primaryKey({ columns: [t.account, t.post] }),
  index('post_impressions_account_viewed').on(t.account, t.viewedAt, t.post),
  index('post_impressions_post').on(t.post),
]);

export const comments = pgTable('comments', {
  id: uuid('id').primaryKey(),
  post: varchar('post', { length: 96 }).notNull().references(() => posts.id, { onDelete: 'cascade' }),
  author: text('author').notNull(),
  authorAccount: uuid('author_account').references(() => accounts.id, { onDelete: 'set null' }),
  body: text('body').notNull(),
  createdAt: time('created_at').notNull(),
  gifSlug: varchar('gif_slug', { length: 180 }),
  parentId: uuid('parent_id').references((): AnyPgColumn => comments.id),
  removedScope: text('removed_scope'),
}, (t) => [index('comments_post_date').on(t.post, t.createdAt.desc(), t.id.desc()), index('comments_parent').on(t.parentId),
  index('comments_author_account').on(t.authorAccount),
  check('comments_removed_scope_check', sql`${t.removedScope} in ('community', 'site')`)]);

export const commentLikes = pgTable('comment_likes', {
  comment: uuid('comment').notNull().references(() => comments.id, { onDelete: 'cascade' }),
  account: uuid('account').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.comment, t.account] })]);

export const bookmarks = pgTable('bookmarks', {
  account: uuid('account').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  post: varchar('post', { length: 96 }).notNull().references(() => posts.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.account, t.post] })]);

const instant = (name: string) => timestamp(name, { withTimezone: true });
export const mailboxChallenges = pgTable('mailbox_challenges', {
  tokenHash: text('token_hash').primaryKey(),
  mailboxKey: text('mailbox_key').notNull(),
  ownerId: uuid('owner_id').references(() => accounts.id, { onDelete: 'cascade' }),
  expiresAt: instant('expires_at').notNull(),
}, (t) => [index('mailbox_challenges_expiry').on(t.expiresAt)]);

export const boardActions = pgTable('board_actions', {
  post: varchar('post', { length: 96 }).notNull().references(() => posts.id, { onDelete: 'cascade' }),
  actor: uuid('actor').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  earnedAt: instant('earned_at'),
  active: boolean('active').notNull(),
}, (t) => [primaryKey({ columns: [t.post,t.actor,t.kind] }),
  check('board_actions_kind_check', sql`${t.kind} in ('moxie','save')`),
  index('board_earned').on(t.earnedAt,t.post).where(sql`${t.active} and ${t.earnedAt} is not null`)]);

export const boardPeriods = pgTable('board_periods', {
  kind: text('kind').notNull(),
  startsAt: instant('starts_at').notNull(),
  endsAt: instant('ends_at').notNull(),
  winners: jsonb('winners'),
}, (t) => [primaryKey({ columns: [t.kind,t.startsAt] }),
  check('board_periods_kind_check', sql`${t.kind} in ('week','month')`),
  check('board_periods_check', sql`${t.endsAt} > ${t.startsAt}`),
  index('board_open_periods').on(t.endsAt).where(sql`${t.winners} is null`)]);

export const reports = pgTable('reports', {
  post: varchar('post', { length: 96 }).notNull().references(() => posts.id, { onDelete: 'cascade' }),
  account: uuid('account').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  reason: text('reason').notNull(),
  createdAt: time('created_at').notNull(),
  resolvedAt: time('resolved_at'),
}, (t) => [primaryKey({ columns: [t.post, t.account] })]);

export const communityMembers = pgTable('community_members', {
  community: varchar('community', { length: 48 }).notNull().references(() => categories.id, { onDelete: 'cascade' }),
  account: uuid('account').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.community, t.account] }), index('community_members_account').on(t.account, t.community)]);

export const communityModerators = pgTable('community_moderators', {
  community: varchar('community', { length: 48 }).notNull().references(() => categories.id, { onDelete: 'cascade' }),
  account: uuid('account').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.community, t.account] })]);

export const communityRestrictions = pgTable('community_restrictions', {
  community: varchar('community', { length: 48 }).notNull().references(() => categories.id, { onDelete: 'cascade' }),
  account: uuid('account').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  reason: text('reason').notNull(),
}, (t) => [primaryKey({ columns: [t.community, t.account] })]);

export const communityPins = pgTable('community_pins', {
  community: varchar('community', { length: 48 }).primaryKey().references(() => categories.id, { onDelete: 'cascade' }),
  post: varchar('post', { length: 96 }).notNull().references(() => posts.id, { onDelete: 'cascade' }),
});

export const communityAppeals = pgTable('community_appeals', {
  post: varchar('post', { length: 96 }).notNull().references(() => posts.id, { onDelete: 'cascade' }),
  removedAt: time('removed_at').notNull(),
  body: text('body').notNull(),
  createdAt: time('created_at').notNull(),
  decision: text('decision'),
}, (t) => [primaryKey({ columns: [t.post, t.removedAt] }),
  check('community_appeals_decision_check', sql`${t.decision} in ('uphold', 'restore', 'closed')`)]);

export const communityCommentReports = pgTable('community_comment_reports', {
  comment: uuid('comment').notNull().references(() => comments.id, { onDelete: 'cascade' }),
  account: uuid('account').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  reason: text('reason').notNull(),
  createdAt: time('created_at').notNull(),
  resolvedAt: time('resolved_at'),
}, (t) => [primaryKey({ columns: [t.comment, t.account] })]);

export const communityVisits = pgTable('community_visits', {
  community: varchar('community', { length: 48 }).notNull().references(() => categories.id, { onDelete: 'cascade' }),
  visitor: uuid('visitor').notNull(),
  day: date('day').notNull(),
  shared: boolean('shared').notNull(),
}, (t) => [primaryKey({ columns: [t.community, t.visitor, t.day] }), index('community_visits_day').on(t.day)]);

export const limits = pgTable('request_limits', {
  key: text('key').primaryKey(),
  expiresAt: time('expires_at').notNull(),
  count: integer('count').notNull(),
});

export const presence = pgTable('presence', {
  id: uuid('id').primaryKey(),
  seenAt: time('seen_at').notNull(),
  reason: text('reason'),
}, (t) => [index('presence_seen').on(t.seenAt)]);

export const mediaJobs = pgTable('media_jobs', {
  post: varchar('post', { length: 96 }).primaryKey().references(() => posts.id, { onDelete: 'cascade' }),
  owner: uuid('owner').references(() => accounts.id, { onDelete: 'cascade' }),
  source: text('source').notNull(),
  storage: text('storage').notNull().default('local'),
  status: text('status').notNull().default('queued'),
  attempts: integer('attempts').notNull().default(0),
  availableAt: time('available_at').notNull(),
  claim: uuid('claim'),
}, (t) => [
  check('media_jobs_status', sql`${t.status} in ('queued','processing','ready','failed')`),
  check('media_jobs_storage', sql`${t.storage} in ('local','r2')`),
  index('media_jobs_available').on(t.availableAt).where(sql`${t.status} in ('queued','processing')`),
]);
