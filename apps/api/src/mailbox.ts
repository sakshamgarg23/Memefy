import { createHash, randomBytes } from 'node:crypto';
import nodemailer from 'nodemailer';
import { z } from 'zod';
import type { Pool } from './posts.js';
import { HttpError, parse } from './identity.js';

const emailField = z.string().trim().max(254).pipe(z.email()).transform(email => email.toLowerCase());
export type Mailer = (to: string, code: string) => Promise<void>;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export function mailboxKey(address: string) {
  let [local, domain] = address.toLowerCase().split('@') as [string, string];
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.split('+')[0]!.replaceAll('.', '');
    domain = 'gmail.com';
  }
  return hash(local + '@' + domain);
}

export function brevoMailer(login?: string, key?: string, from?: string): Mailer | undefined {
  if (!login || !key || !from) return undefined;
  const transport = nodemailer.createTransport({
    host: 'smtp-relay.brevo.com',
    port: 587,
    secure: false,
    requireTLS: true,
    auth: { user: login, pass: key },
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 8000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return async (to, code) => {
    await transport.sendMail({
      from: { name: 'Memeify', address: from },
      to: { name: '', address: to },
      subject: 'Your Memeify verification code',
      text: `Your Memeify verification code is ${code}. It expires in 10 minutes. Only enter this code in Memeify.`,
    });
  };
}

export function readMailbox(input: unknown) {
  return parse(z.object({ email: emailField }), input).email;
}

export async function deliverCode(pool: Pool, mailer: Mailer | undefined, email: string, owner: string | null) {
  if (!mailer) throw new HttpError(503, 'Email verification is temporarily unavailable.');
  const code = randomBytes(12).toString('base64url');
  const token = hash(code);
  await pool.query('delete from mailbox_challenges where expires_at <= now()');
  await pool.query(`insert into mailbox_challenges(token_hash,mailbox_key,owner_id,expires_at)
    values ($1,$2,$3,now()+interval '10 minutes')`, [token, mailboxKey(email), owner]);
  try { await mailer(email, code); }
  catch {
    await pool.query('delete from mailbox_challenges where token_hash=$1', [token]);
    throw new HttpError(503, 'Email delivery is temporarily unavailable. Try again shortly.');
  }
}

export async function consumeCode(client: Pick<Pool,'query'>, input: unknown, owner: string | null) {
  const { email, code } = parse(z.object({ email: emailField, code: z.string().trim().regex(/^[A-Za-z0-9_-]{16}$/) }), input);
  const key = mailboxKey(email);
  const used = await client.query(`delete from mailbox_challenges where token_hash=$1 and mailbox_key=$2
    and owner_id is not distinct from $3::uuid and expires_at>clock_timestamp()`, [hash(code),key,owner]);
  if (!used.rowCount) throw new HttpError(400, 'That verification code is invalid or expired.');
  return key;
}
