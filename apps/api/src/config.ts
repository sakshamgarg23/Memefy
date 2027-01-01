import { databaseUrlSchema } from '../../../packages/database/dist/index.js';
import { z } from 'zod';

const config = z.object({
  DATABASE_URL: databaseUrlSchema,
  NEON_AUTH_BASE_URL: z.string().trim().regex(/^https:\/\/[a-z\d.-]+\.neon\.tech\/[a-z\d_-]+\/auth$/i).optional(),
  NEON_AUTH_ORIGIN: z.string().trim().regex(/^https:\/\/[a-z\d.-]+$/i).optional(),
  GOOGLE_SIGN_IN_CLIENT_ID: z.string().trim().regex(/^[a-z\d-]+\.apps\.googleusercontent\.com$/i).optional(),
  R2_ACCOUNT_ID: z.string().trim().regex(/^[a-f\d]{32}$/i).optional(),
  R2_BUCKET: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/).optional(),
  R2_ACCESS_KEY_ID: z.string().trim().regex(/^[a-f\d]{32}$/i).optional(),
  R2_SECRET_ACCESS_KEY: z.string().trim().regex(/^[a-f\d]{64}$/i).optional(),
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
  const r2Fields = ['R2_ACCOUNT_ID', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'] as const;
  if (r2Fields.some(field => env[field])) {
    for (const field of r2Fields) {
      if (!env[field]) ctx.addIssue({ code: 'custom', path: [field], message: 'Required for R2 uploads.' });
    }
  }
  const mailFields = ['BREVO_SMTP_LOGIN', 'BREVO_SMTP_KEY', 'MEMEIFY_MAIL_FROM'] as const;
  if (!mailFields.some(field => env[field])) return;
  for (const field of mailFields) {
    if (!env[field]) ctx.addIssue({ code: 'custom', path: [field], message: 'Required for Brevo SMTP.' });
  }
});

export const loadConfig = (environment: NodeJS.ProcessEnv) => config.safeParse(environment);

export function r2Settings(env: z.infer<typeof config>) {
  const { R2_ACCOUNT_ID: accountId, R2_BUCKET: bucket, R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secretAccessKey } = env;
  if (accountId && bucket && accessKeyId && secretAccessKey) return { accountId, bucket, accessKeyId, secretAccessKey };
}
