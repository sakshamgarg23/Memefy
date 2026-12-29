import { databaseUrlSchema } from '../../../packages/database/dist/index.js';
import { z } from 'zod';

const config = z.object({
  DATABASE_URL: databaseUrlSchema,
  NEON_AUTH_BASE_URL: z.string().trim().regex(/^https:\/\/[a-z\d.-]+\.neon\.tech\/[a-z\d_-]+\/auth$/i).optional(),
  NEON_AUTH_ORIGIN: z.string().trim().regex(/^https:\/\/[a-z\d.-]+$/i).optional(),
  BREVO_SMTP_LOGIN: z.string().trim().optional(),
  BREVO_SMTP_KEY: z.string().trim().optional(),
  MEMEIFY_MAIL_FROM: z.string().trim().pipe(z.union([z.email(), z.literal('')])).optional(),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
  DB_POOL_SIZE: z.coerce.number().int().min(1).max(30).default(8),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']).default('info'),
  MEMEIFY_ADMIN_PASSWORD: z.preprocess((value) => value === '' ? undefined : value, z.string().min(12).max(256).optional()),
  MEMEIFY_DATA_DIR: z.string().min(1).optional(),
  MEMEIFY_WEB_DIR: z.string().min(1).optional(),
  MEMEIFY_SECURE_COOKIES: z.enum(['0', '1']).optional(),
  MEMEIFY_TRUST_PROXY: z.enum(['0', '1']).optional(),
  MEMEIFY_PROCESS_MEDIA: z.enum(['0', '1']).optional(),
}).superRefine((env, ctx) => {
  if (Boolean(env.NEON_AUTH_BASE_URL) !== Boolean(env.NEON_AUTH_ORIGIN)) {
    ctx.addIssue({ code: 'custom', path: ['NEON_AUTH_BASE_URL'], message: 'Set both Neon Auth URL and trusted origin.' });
  }
  const mailFields = ['BREVO_SMTP_LOGIN', 'BREVO_SMTP_KEY', 'MEMEIFY_MAIL_FROM'] as const;
  if (!mailFields.some(field => env[field])) return;
  for (const field of mailFields) {
    if (!env[field]) ctx.addIssue({ code: 'custom', path: [field], message: 'Required for Brevo SMTP.' });
  }
});

export const loadConfig = (environment: NodeJS.ProcessEnv) => config.safeParse(environment);
