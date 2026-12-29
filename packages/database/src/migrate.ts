import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createPool, databaseUrlSchema } from './index.js';
import { seedUsernames } from './username-seed.js';

if (!process.env.DATABASE_URL_UNPOOLED && !process.env.DATABASE_URL && existsSync('.env')) loadEnvFile();
const connection = databaseUrlSchema.safeParse(process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL);
if (!connection.success) {
  console.error('Set DATABASE_URL_UNPOOLED or DATABASE_URL to a PostgreSQL connection URL.');
  process.exit(1);
}

// A session-scoped lock serializes migration jobs even if two deploys overlap.
const migrationLock = '726167519420253';
const pool = createPool({
  connectionString: connection.data,
  max: 1,
  statementTimeoutMs: 60_000,
  onBackgroundError: () => console.error('An idle migration connection failed.'),
});

try {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1::bigint)', [migrationLock]);
    await migrate(drizzle(client), {
      migrationsFolder: fileURLToPath(new URL('../drizzle/', import.meta.url)),
    });
    console.log('Memeify PostgreSQL migrations applied.');
    const { total, available } = await seedUsernames(client);
    console.log(`Anonymous usernames available ${available} of ${total}.`);
  } finally {
    // Destroy the connection to release its lock on both success and failure.
    client.release(true);
  }
} catch (error) {
  const code = error instanceof Error && 'code' in error ? String(error.code) : 'migration_failed';
  console.error(`Memeify could not apply PostgreSQL migrations (${code}).`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
