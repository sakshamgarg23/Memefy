import { asc } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { z } from 'zod';
import { accounts, categories, comments, communityMembers, mediaJobs, posts, usernamePool } from './schema.js';

export const databaseUrlSchema = z.url({ protocol: /^postgres(?:ql)?$/ });

export interface Category {
  id: string;
  name: string;
  description: string;
  avatar?: string | null;
}

export interface PlatformDatabase {
  ready(): Promise<void>;
  listCategories(): Promise<Category[]>;
  close(): Promise<void>;
}

export interface PoolOptions {
  connectionString: string;
  max: number;
  statementTimeoutMs: number;
  onBackgroundError: (error: Error) => void;
}

export function createPool(options: PoolOptions): pg.Pool {
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    max: options.max,
    connectionTimeoutMillis: 1500,
    idleTimeoutMillis: 30_000,
    statement_timeout: options.statementTimeoutMs,
    application_name: 'memeify-platform',
  });
  pool.on('error', options.onBackgroundError);
  return pool;
}

export function openPlatformDatabase(options: PoolOptions): PlatformDatabase & { pool: pg.Pool } {
  const pool = createPool(options);
  const db = drizzle(pool);
  let categoriesCache: { until: number; value: Promise<Category[]> } | undefined;

  return {
    pool,
    async ready() {
      await db.select({ rules: categories.rules, ownerAccount: categories.ownerAccount, avatar: categories.avatar }).from(categories).limit(1);
      await db.select({ community: communityMembers.community }).from(communityMembers).limit(1);
      await db.select({ published: posts.published }).from(posts).limit(1);
      await db.select({ storage: mediaJobs.storage }).from(mediaJobs).limit(1);
      await db.select({ parentId: comments.parentId, gifSlug: comments.gifSlug }).from(comments).limit(1);
      await db.select({ loginId: accounts.loginId, unlocked: accounts.boardUnlocked, googleAuthId: accounts.googleAuthId }).from(accounts).limit(1);
      await db.select({ key: usernamePool.key }).from(usernamePool).limit(1);
    },
    listCategories() {
      if (categoriesCache && categoriesCache.until > Date.now()) return categoriesCache.value;
      const value = db.select({
        id: categories.id,
        name: categories.name,
        description: categories.description,
        avatar: categories.avatar,
      }).from(categories).orderBy(asc(categories.displayOrder), asc(categories.id)).then(rows => rows);
      categoriesCache = { until: Date.now() + 5000, value };
      void value.catch(() => { if (categoriesCache?.value === value) categoriesCache = undefined; });
      return value;
    },
    close: () => pool.end(),
  };
}
