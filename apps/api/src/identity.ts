import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Pool } from './posts.js';
import type { managedAuth } from './neon-auth.js';
import { consumeCode, deliverCode, mailboxKey, readMailbox, type Mailer } from './mailbox.js';

export class HttpError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message); }
}

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError(400, 'Check the supplied fields and try again.');
  return result.data;
}

export const uuid = z.uuid();
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const sessionSeconds = 7 * 24 * 3600;
const usernameCooldownMs = 30 * 24 * 60 * 60 * 1000;
const passwordField = z.string().min(12).max(128);
const loginField = z.string().trim().toLowerCase().regex(/^(?:[a-z0-9_]{3,28}|mm-[a-f0-9]{32})$/);

type Account = { id: string; handle: string; avatarId: string; loginId: string | null; verified: boolean; usernameChangeAfter: number | null };
export type GoogleAccount = { sub: string; email: string; authoritativeEmail: boolean };
const googleSessionCookie = '__Host-moxio-google-session';

export function usernameProblem(value: string) {
  if (!/^[a-z][a-z0-9_]{2,27}$/i.test(value)) return 'Use 3–28 letters, numbers, or underscores. Start with a letter.';
  const lower = value.toLowerCase();
  const compact = lower.replace(/_/g, '');
  if (/^(?:moxio|memeify|admin|administrator|moderator|modteam|official|staff|support|system|helpdesk|root|guest|deleted)|(?:official|moderator|memeify|moxio)$/.test(compact)) {
    return 'That username is reserved. Choose another.';
  }
  const folded = compact.replace(/[013457]/g, (digit) => ({ '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't' })[digit]!);
  if (/nigg|fagg|ch[iu]nk|trann|bhenchod|madarchod|behenchod|rapist|hitler|killall|fuck|whore/.test(folded)) {
    return 'Choose a username without abusive or discriminatory wording.';
  }
}

function cookie(request: FastifyRequest, name: string) {
  const prefix = `${name}=`;
  return request.headers.cookie?.split(';').map((entry) => entry.trim()).find((entry) => entry.startsWith(prefix))?.slice(prefix.length);
}

function setCookie(reply: FastifyReply, name: string, value: string, maxAge: number, secure: boolean) {
  reply.header('Set-Cookie', `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`);
}

let hashing = 0;
async function derive(password: string, salt: string) {
  if (hashing >= 2) throw new HttpError(503, 'Sign-in is busy. Try again shortly.');
  hashing++;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 160 * 1024 ** 2 }, (error, value) => {
        if (error) reject(error);
        else resolve(value);
      });
    });
  } finally {
    hashing--;
  }
}

export function identity(pool: Pool, secure: boolean, adminPassword?: string, mailer?: Mailer, managed?: ReturnType<typeof managedAuth>) {
  function visitor(request: FastifyRequest, reply: FastifyReply) {
    const current = uuid.safeParse(cookie(request, 'memeify_visitor'));
    if (current.success) return current.data;
    const id = randomUUID();
    setCookie(reply, 'memeify_visitor', id, 365 * 24 * 3600, secure);
    return id;
  }

  async function session(request: FastifyRequest, admin = false) {
    const googleToken = !admin && managed ? cookie(request, googleSessionCookie) : undefined;
    if (googleToken && /^[a-f0-9]{64}$/.test(googleToken)) {
      const { rows: [account] } = await pool.query<Account & { neonAuthId: string | null }>(
        `select a.id,a.handle,a.avatar_id::text as "avatarId",null as "loginId",true as verified,
          a.username_change_after::float8 as "usernameChangeAfter",a.neon_auth_id as "neonAuthId"
         from sessions s join accounts a on a.id=s.account
         where s.digest=$1 and s.expires_at>$2 and a.google_auth_id is not null`, [digest(googleToken), Date.now()]);
      if (account) {
        await checkNeonAccount(pool, account.neonAuthId);
        const { neonAuthId, ...publicAccount } = account;
        return publicAccount;
      }
    }
    if (managed && !admin) {
      const user = await managed.viewer(request);
      if (!user) return null;
      const { rows } = await pool.query<Account>(
        `select id,handle,avatar_id::text as "avatarId",null as "loginId",true as verified,username_change_after::float8 as "usernameChangeAfter"
         from accounts where neon_auth_id=$1 and mailbox_key=$2`,
        [user.sub, mailboxKey(user.email)]);
      return rows[0] ?? null;
    }
    const token = cookie(request, admin ? 'memeify_operator' : 'memeify_session');
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
    const result = await pool.query<Omit<Account, 'id' | 'handle' | 'avatarId'> & { id: string | null; handle: string | null; avatarId: string | null }>(
      `select a.id,a.handle,a.avatar_id::text as "avatarId",a.login_id as "loginId",a.mailbox_key is not null as verified,
         a.username_change_after::float8 as "usernameChangeAfter" from sessions s left join accounts a on s.account=a.id
       where s.digest=$1 and s.expires_at>$2 and (s.account is null)=$3`, [digest(token), Date.now(), admin]);
    return result.rows[0] ?? null;
  }

  async function requireAccount(request: FastifyRequest) {
    const account = await session(request);
    if (!account?.id || !account.handle) throw new HttpError(401, 'Sign in to participate.');
    return { id: account.id, handle: account.handle };
  }

  async function requireVerified(request: FastifyRequest, verificationMessage = 'Verify your email on your profile to give Moxies and saves.') {
    const account = await session(request);
    if (!account?.id || !account.handle) throw new HttpError(401, 'Sign in to participate.');
    if (!account.verified) throw new HttpError(403, verificationMessage);
    return { id: account.id, handle: account.handle };
  }

  async function requestCode(request: FastifyRequest, reply: FastifyReply) {
    const email = readMailbox(request.body);
    const viewer = await session(request);
    if (viewer?.verified) throw new HttpError(409, 'This account is already verified.');
    await limit(reply, 'mail:ip:' + digest(request.ip), 12, 3_600_000);
    await limit(reply, 'mail:address:' + mailboxKey(email), 3, 900_000);
    await deliverCode(pool, mailer, email, viewer?.id ?? null);
    return { sent: true };
  }

  function duplicateMailbox(error: unknown) {
    if (typeof error === 'object' && error && 'constraint' in error && error.constraint === 'accounts_mailbox_key_unique') {
      throw new HttpError(409, 'This email already belongs to an account. Sign in with your private ID.');
    }
    throw error;
  }

  async function verifyExisting(request: FastifyRequest, reply: FastifyReply) {
    const owner = await requireAccount(request);
    await limit(reply, 'mail:verify:' + owner.id, 10, 600_000);
    const client = await pool.connect();
    try {
      await client.query('begin');
      const key = await consumeCode(client, request.body, owner.id);
      await client.query('select board_prepare()');
      const result = await client.query('update accounts set mailbox_key=$2 where id=$1 and mailbox_key is null', [owner.id,key]);
      if (!result.rowCount) throw new HttpError(409, 'This account is already verified.');
      // A legacy Moxie may now be the tenth verified vote on an existing post.
      await client.query(`update accounts set board_unlocked=true where not board_unlocked and id in (
        select p.author_account from board_actions mine join posts p on p.id=mine.post
        join board_actions e on e.post=p.id and e.active and e.kind='moxie'
        join accounts a on a.id=e.actor and a.mailbox_key is not null
        where mine.actor=$1 and mine.kind='moxie' and mine.active and p.published and p.hidden_at is null
        group by p.id having count(*)>=10)`, [owner.id]);
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      duplicateMailbox(error);
    } finally { client.release(); }
    return { account: await session(request) };
  }

  async function requireAdmin(request: FastifyRequest) {
    if (!await session(request, true)) throw new HttpError(401, 'Sign in to open the admin dashboard.');
  }

  async function limit(reply: FastifyReply, key: string, maximum: number, windowMs: number) {
    const now = Date.now();
    const { rows } = await pool.query<{ count: number; expires_at: string }>(`
      insert into request_limits values ($1,$2,1)
      on conflict(key) do update set count=case when request_limits.expires_at <= $3 then 1 else least(request_limits.count+1,100000) end,
      expires_at=case when request_limits.expires_at <= $3 then excluded.expires_at else request_limits.expires_at end
      returning count,expires_at`, [key, now + windowMs, now]);
    if (rows[0]!.count > maximum) {
      reply.header('Retry-After', Math.ceil((Number(rows[0]!.expires_at) - now) / 1000));
      throw new HttpError(429, 'Too many requests. Try again shortly.');
    }
  }

  async function pace(reply: FastifyReply, key: string, intervalMs: number, burst: number) {
    // The virtual clock advances one interval per accepted request. PostgreSQL serializes
    // updates for each key so concurrent requests share the same burst across instances.
    const now = Date.now();
    const slack = (burst - 1) * intervalMs;
    const bucket = 'pace:' + key;
    const accepted = await pool.query(`
      insert into request_limits(key,expires_at,count) values($1,$2::bigint+$3,1)
      on conflict(key) do update set expires_at=greatest(request_limits.expires_at,$2) + $3
      where request_limits.expires_at <= $2::bigint + $4 returning expires_at`, [bucket, now, intervalMs, slack]);
    if (accepted.rowCount) return;
    const { rows: [current] } = await pool.query<{ expires_at: string }>(
      'select expires_at from request_limits where key=$1', [bucket]);
    const retry = Math.max(1, Math.ceil((Number(current?.expires_at ?? now) - Date.now() - slack) / 1000));
    reply.header('Retry-After', retry);
    throw new HttpError(429, 'Too many requests. Try again shortly.');
  }

  async function pruneLimits() {
    await pool.query(`
      delete from request_limits where expires_at <= $1 and key in (
        select key from request_limits where expires_at <= $1 order by expires_at limit 5000
      )`, [Date.now()]);
  }

  async function logout(request: FastifyRequest, reply: FastifyReply, admin = false) {
    const name = admin ? 'memeify_operator' : 'memeify_session';
    const token = cookie(request, name);
    if (token) await pool.query('delete from sessions where digest=$1 and (account is null)=$2', [digest(token), admin]);
    setCookie(reply, name, '', 0, secure);
  }

  async function logoutGoogle(request: FastifyRequest, reply: FastifyReply) {
    const token = cookie(request, googleSessionCookie);
    if (token) await pool.query('delete from sessions where digest=$1 and account is not null', [digest(token)]);
    setCookie(reply, googleSessionCookie, '', 0, true);
    return Boolean(token);
  }

  async function issueSession(request: FastifyRequest, account: string | null, writer: Pick<Pool, 'query'> = pool, google = false) {
    const token = randomBytes(32).toString('hex');
    const lifetime = account === null ? 8 * 3600 : sessionSeconds;
    const name = google ? googleSessionCookie : account === null ? 'memeify_operator' : 'memeify_session';
    const previous = cookie(request, name);
    await writer.query(`with revoked as (delete from sessions where digest=$4 and (account is null)=$5)
      insert into sessions(digest,account,expires_at) values ($1,$2,$3)`,
    [digest(token), account, Date.now() + lifetime * 1000, previous ? digest(previous) : null, account === null]);
    return { name, token, lifetime };
  }

  async function takeUsername(client: Pick<Pool, 'query'>) {
    const { rows: [name] } = await client.query<{ key: string; handle: string }>(`
      select n.key,n.handle from username_pool n where not n.claimed
      and not exists(select 1 from accounts a where lower(a.handle)=n.key)
      order by random() limit 1 for update of n skip locked`);
    if (!name) throw new HttpError(503, 'New accounts are temporarily unavailable. Try again later.');
    return name;
  }

  async function syncManaged(request: FastifyRequest, reply: FastifyReply) {
    const user = await managed?.viewer(request);
    if (!user) throw new HttpError(401, 'Sign in with a verified email to continue.');
    await limit(reply, 'neon:sync:' + digest(user.sub), 12, 60_000);
    const key = mailboxKey(user.email);
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', ['neon:mail:' + key]);
      const { rows } = await client.query<Pick<Account, 'id' | 'handle' | 'avatarId' | 'usernameChangeAfter'> & { neon_auth_id: string | null; mailbox_key: string }>(
        `select id,handle,avatar_id::text as "avatarId",neon_auth_id,mailbox_key,username_change_after::float8 as "usernameChangeAfter"
         from accounts where neon_auth_id=$1 or mailbox_key=$2 for update`,
        [user.sub, key]);
      const existing = rows[0];
      if (rows.length > 1 || (existing && (existing.mailbox_key !== key || (existing.neon_auth_id && existing.neon_auth_id !== user.sub)))) {
        throw new HttpError(409, 'This email is already linked. Sign in using the email you originally verified.');
      }
      let account: Pick<Account, 'id' | 'handle' | 'avatarId' | 'usernameChangeAfter'>;
      if (existing) {
        if (!existing.neon_auth_id) await client.query('update accounts set neon_auth_id=$2 where id=$1', [existing.id, user.sub]);
        account = existing;
      } else {
        const id = randomUUID();
        const name = await takeUsername(client);
        const { rows: [created] } = await client.query<{ avatarId: string }>(
          'insert into accounts(id,handle,mailbox_key,neon_auth_id) values ($1,$2,$3,$4) returning avatar_id::text as "avatarId"',
          [id, name.handle, key, user.sub]);
        await client.query('update username_pool set claimed=true,reserved_for=$2 where key=$1', [name.key, id]);
        account = { id, handle: name.handle, avatarId: created!.avatarId, usernameChangeAfter: null };
      }
      await client.query('commit');
      return { account: { id: account.id, handle: account.handle, avatarId: account.avatarId, loginId: null,
        verified: true, usernameChangeAfter: account.usernameChangeAfter } };
    } catch (error) {
      await client.query('rollback');
      if (typeof error === 'object' && error && 'code' in error && error.code === '23505') {
        throw new HttpError(409, 'Account linking changed. Sign in again to continue.');
      }
      throw error;
    } finally { client.release(); }
  }

  async function checkNeonAccount(client: Pick<Pool, 'query'>, id: string | null) {
    if (!id) return;
    const { rows: [user] } = await client.query<{ banned: boolean }>(
      'select (coalesce(banned,false) and ("banExpires" is null or "banExpires">now())) as banned from neon_auth."user" where id=$1', [id]);
    if (!user || user.banned) throw new HttpError(403, 'This account is unavailable. Contact Moxio support.');
  }

  async function syncGoogle(user: GoogleAccount, request: FastifyRequest, reply: FastifyReply) {
    await limit(reply, 'google:sync:' + digest(user.sub), 12, 60_000);
    const key = mailboxKey(user.email);
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', ['neon:mail:' + key]);
      const { rows } = await client.query<Account & { googleAuthId: string | null; neonAuthId: string | null; mailboxKey: string }>(
        `select id,handle,avatar_id::text as "avatarId",username_change_after::float8 as "usernameChangeAfter",
          google_auth_id as "googleAuthId",neon_auth_id as "neonAuthId",mailbox_key as "mailboxKey"
         from accounts where google_auth_id=$1 or mailbox_key=$2 for update`, [user.sub, key]);
      const existing = rows[0];
      if (rows.length > 1 || (existing && (existing.mailboxKey !== key || (existing.googleAuthId && existing.googleAuthId !== user.sub)))) {
        throw new HttpError(409, 'This email is already linked. Sign in using the email you originally verified.');
      }
      if (existing && !existing.googleAuthId && !user.authoritativeEmail) {
        throw new HttpError(409, 'Use email sign-in to access this existing account.');
      }
      let account: Pick<Account, 'id' | 'handle' | 'avatarId' | 'usernameChangeAfter'>;
      if (existing) {
        await checkNeonAccount(client, existing.neonAuthId);
        if (!existing.googleAuthId) await client.query('update accounts set google_auth_id=$2 where id=$1', [existing.id, user.sub]);
        account = existing;
      } else {
        const id = randomUUID();
        const name = await takeUsername(client);
        const { rows: [created] } = await client.query<{ avatarId: string }>(
          'insert into accounts(id,handle,mailbox_key,google_auth_id) values ($1,$2,$3,$4) returning avatar_id::text as "avatarId"',
          [id, name.handle, key, user.sub]);
        await client.query('update username_pool set claimed=true,reserved_for=$2 where key=$1', [name.key, id]);
        account = { id, handle: name.handle, avatarId: created!.avatarId, usernameChangeAfter: null };
      }
      const session = await issueSession(request, account.id, client, true);
      await client.query('commit');
      setCookie(reply, session.name, session.token, session.lifetime, true);
      return { account: { id: account.id, handle: account.handle, avatarId: account.avatarId, loginId: null,
        verified: true, usernameChangeAfter: account.usernameChangeAfter } };
    } catch (error) {
      await client.query('rollback');
      if (typeof error === 'object' && error && 'code' in error && error.code === '23505') {
        throw new HttpError(409, 'Account linking changed. Sign in again to continue.');
      }
      throw error;
    } finally { client.release(); }
  }

  async function authenticate(request: FastifyRequest, reply: FastifyReply, register: boolean) {
    const { password } = parse(z.object({ password: passwordField }), request.body);
    await limit(reply, `auth:ip:${digest(request.ip)}`, 30, 600_000);
    await pool.query('delete from sessions where expires_at <= $1', [Date.now()]);
    await pruneLimits();
    if (register) {
      if (await session(request)) throw new HttpError(409, 'You are already signed in.');
      await limit(reply, `register:ip:${digest(request.ip)}`, 10, 3_600_000);
      parse(z.object({ code: z.string().length(16) }), request.body);
      const salt = randomBytes(16).toString('hex');
      const id = randomUUID();
      const loginId = `mm-${randomBytes(16).toString('hex')}`;
      const client = await pool.connect();
      try {
        await client.query('begin');
        const key = await consumeCode(client, request.body, null);
        const hash = await derive(password, salt);
        const name = await takeUsername(client);
        const { rows: [created] } = await client.query<{ avatarId: string }>(
          'insert into accounts(id,handle,password,login_id,mailbox_key) values ($1,$2,$3,$4,$5) returning avatar_id::text as "avatarId"',
          [id, name.handle, `${salt}:${hash.toString('hex')}`, loginId,key]);
        const avatarId = created!.avatarId;
        await client.query('update username_pool set claimed=true,reserved_for=$2 where key=$1', [name.key, id]);
        const session = await issueSession(request, id, client);
        await client.query('commit');
        setCookie(reply, session.name, session.token, session.lifetime, secure);
        return { account: { id, handle: name.handle, avatarId, loginId, verified: true, usernameChangeAfter: null } };
      } catch (error) {
        await client.query('rollback');
        return duplicateMailbox(error);
      } finally { client.release(); }
    }
    const input = parse(z.object({ loginId: loginField.optional(), handle: loginField.optional() }), request.body);
    const loginId = parse(loginField, input.loginId ?? input.handle);
    await limit(reply, `auth:login:${digest(loginId)}`, 8, 600_000);
    const { rows: [account] } = await pool.query<Account & { password: string }>(
      `select id,handle,avatar_id::text as "avatarId",login_id as "loginId",password,mailbox_key is not null as verified,
         username_change_after::float8 as "usernameChangeAfter" from accounts where login_id=$1`, [loginId]);
    const [salt, expected] = account?.password.split(':') ?? ['0'.repeat(32), '0'.repeat(64)];
    const actual = await derive(password, salt!);
    if (!account || !/^[a-f0-9]{64}$/.test(expected ?? '') || !timingSafeEqual(actual, Buffer.from(expected!, 'hex'))) {
      throw new HttpError(401, 'Incorrect sign-in ID or password.');
    }
    const issued = await issueSession(request, account.id);
    setCookie(reply, issued.name, issued.token, issued.lifetime, secure);
    return { account: { id: account.id, handle: account.handle, avatarId: account.avatarId, loginId: account.loginId, verified: account.verified,
      usernameChangeAfter: account.usernameChangeAfter } };
  }

  async function availability(id: string, handle: string) {
    const problem = usernameProblem(handle);
    if (problem) return { available: false, message: problem };
    const { rows: [result] } = await pool.query<{ available: boolean }>(`
      select not exists(select 1 from accounts where lower(handle)=lower($1) and id<>$2)
        and not exists(select 1 from username_pool where key=lower($1) and claimed and reserved_for is distinct from $2) as available`,
      [handle, id]);
    return { available: result!.available, message: result!.available ? 'Username is available.' : 'That username is already taken.' };
  }

  async function rename(id: string, handle: string) {
    const client = await pool.connect();
    try {
      await client.query('begin');
      const { rows: [account] } = await client.query<Account>(`select id,handle,avatar_id::text as "avatarId",
        case when neon_auth_id is null then login_id end as "loginId",mailbox_key is not null as verified,
        username_change_after::float8 as "usernameChangeAfter" from accounts where id=$1 for update`, [id]);
      if (!account) throw new HttpError(401, 'Sign in to change your username.');
      if (handle === account.handle) {
        await client.query('commit');
        return { account };
      }
      const problem = usernameProblem(handle);
      if (problem) throw new HttpError(400, problem);
      const now = Date.now();
      if (account.usernameChangeAfter != null && account.usernameChangeAfter > now) {
        throw new HttpError(409, 'You can change your username once every 30 days.');
      }
      const reservation = await client.query(`insert into username_pool(key,handle,reserved_for,claimed) values (lower($1),$1,$2,true)
        on conflict(key) do update set claimed=true,reserved_for=$2 where not username_pool.claimed or username_pool.reserved_for=$2`, [handle, id]);
      if (!reservation.rowCount) throw new HttpError(409, 'That username is already taken.');
      const usernameChangeAfter = now + usernameCooldownMs;
      await client.query('update accounts set handle=$1,username_change_after=$2 where id=$3', [handle, usernameChangeAfter, id]);
      await client.query('commit');
      return { account: { ...account, handle, usernameChangeAfter } };
    } catch (error) {
      await client.query('rollback');
      if (typeof error === 'object' && error && 'code' in error && error.code === '23505') throw new HttpError(409, 'That username is already taken.');
      throw error;
    } finally { client.release(); }
  }

  async function adminLogin(request: FastifyRequest, reply: FastifyReply) {
    const { password } = parse(z.object({ password: z.string().max(256) }), request.body);
    await limit(reply, `admin:${digest(request.ip)}`, 8, 600_000);
    if (!adminPassword || !timingSafeEqual(Buffer.from(digest(password)), Buffer.from(digest(adminPassword)))) {
      throw new HttpError(401, 'Incorrect password.');
    }
    const session = await issueSession(request, null);
    setCookie(reply, session.name, session.token, session.lifetime, secure);
    const existing = uuid.safeParse(cookie(request, 'memeify_visitor'));
    if (existing.success) await pool.query('delete from presence where id=$1', [existing.data]);
    return { signedIn: true };
  }

  return { visitor, session, syncManaged, syncGoogle, logoutGoogle, requireAccount, requireVerified, requestCode, verifyExisting, requireAdmin, authenticate,
    logout, adminLogin, limit, pace, pruneLimits, availability, rename };
}
