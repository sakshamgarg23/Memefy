import type { FastifyReply, FastifyRequest } from 'fastify';
import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import { z } from 'zod';
import { HttpError } from './identity.js';

const paths = {
  GET: ['get-session', 'token'],
  POST: ['sign-in/email', 'sign-in/social', 'sign-up/email', 'sign-out', 'email-otp/send-verification-otp',
    'email-otp/verify-email', 'email-otp/request-password-reset', 'email-otp/reset-password'],
} as const;
const cookiePrefix = '__Secure-neon-auth.';
const verifierParam = 'neon_auth_session_verifier';
const googleRedirect = z.object({ url: z.url() });
const claims = z.object({
  sub: z.string().min(1).max(128),
  email: z.email().max(254),
  emailVerified: z.literal(true),
  role: z.literal('authenticated'),
  banned: z.boolean().nullish(),
});

export function managedAuth(baseUrl?: string, origin?: string, deploymentHost?: string, productionHost?: string) {
  if (!baseUrl || !origin) return undefined;
  const callbackOrigins = new Set([origin]);
  for (const host of [deploymentHost, productionHost]) {
    if (host) callbackOrigins.add('https://' + host);
  }
  const issuer = new URL(baseUrl).origin;
  const googleInitPath = new URL(baseUrl + '/sign-in/social/init').pathname;
  const keys = createRemoteJWKSet(new URL(baseUrl + '/.well-known/jwks.json'), { timeoutDuration: 4500 });
  const verified = new WeakMap<FastifyRequest, ReturnType<typeof verify>>();

  async function verify(request: FastifyRequest) {
    const match = /^Bearer ([\w.-]{1,8192})$/i.exec(request.headers.authorization ?? '');
    if (!match) return null;
    try {
      const { payload } = await jwtVerify(match[1]!, keys, {
        issuer, audience: issuer, algorithms: ['EdDSA'], requiredClaims: ['exp', 'iat'],
      });
      const result = claims.safeParse(payload);
      return result.success && !result.data.banned ? result.data : null;
    } catch (error) {
      if (error instanceof errors.JWKSTimeout || error instanceof TypeError) {
        throw new HttpError(503, 'Sign-in is temporarily unavailable.');
      }
      if (error instanceof errors.JOSEError) return null;
      throw error;
    }
  }

  function viewer(request: FastifyRequest) {
    const pending = verified.get(request);
    if (pending) return pending;
    const result = verify(request);
    verified.set(request, result);
    return result;
  }

  async function proxy(request: FastifyRequest, reply: FastifyReply) {
    const path = (request.params as { '*': string })['*'];
    const allowed: readonly string[] = request.method === 'GET' ? paths.GET : paths.POST;
    if (!allowed.includes(path)) throw new HttpError(404, 'Sign-in route not found.');
    const incomingOrigin = 'https://' + request.hostname;
    const trustedOrigin = callbackOrigins.has(incomingOrigin) ? incomingOrigin : undefined;
    const google = path === 'sign-in/social';
    const upstream = new URL(baseUrl + '/' + path);
    const verifier = (request.query as Record<string, unknown>)[verifierParam];
    if (verifier !== undefined && path === 'get-session') {
      if (!trustedOrigin || typeof verifier !== 'string' || !/^[\w.~+/=-]{1,2048}$/.test(verifier)) {
        throw new HttpError(400, 'Sign-in could not be verified. Please try again.');
      }
      upstream.searchParams.set(verifierParam, verifier);
    }
    const headers = new Headers({
      Origin: (google || verifier !== undefined ? trustedOrigin : undefined) ?? origin!,
      Accept: 'application/json',
      'X-Neon-Auth-Middleware': 'true',
    });
    const cookies = (request.headers.cookie ?? '').split(';').map(part => part.trim())
      .filter(part => part.startsWith(cookiePrefix));
    if (cookies.length) headers.set('Cookie', cookies.join('; '));
    let body: string | undefined;
    if (google) {
      if (!trustedOrigin || request.headers.origin !== trustedOrigin) {
        throw new HttpError(403, 'Open Memeify to continue with Google.');
      }
      const callback = new URL('/?auth=google', trustedOrigin);
      const failure = new URL(callback);
      failure.searchParams.set('failed', '1');
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify({
        provider: 'google', callbackURL: callback.href, errorCallbackURL: failure.href, disableRedirect: true,
      });
    } else if (request.method === 'POST') {
      const input = z.object({
        email: z.email().max(254).optional(),
        password: z.string().max(128).optional(),
        name: z.string().max(50).optional(),
        otp: z.string().regex(/^\d{6}$/).optional(),
        type: z.literal('email-verification').optional(),
      }).safeParse(request.body ?? {});
      if (!input.success) throw new HttpError(400, 'Check the supplied fields and try again.');
      if ((path === 'sign-up/email' || path === 'email-otp/reset-password') && (input.data.password?.length ?? 0) < 12) {
        throw new HttpError(400, 'Use at least 12 characters for your password.');
      }
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(input.data);
    }
    try {
      const response = await fetch(upstream, {
        method: request.method, headers, body, redirect: 'error', signal: AbortSignal.timeout(8000),
      });
      let data: unknown = await response.json();
      if (google && response.ok) {
        const parsed = googleRedirect.parse(data);
        const redirect = new URL(parsed.url);
        const neonInit = redirect.origin === issuer && redirect.pathname === googleInitPath && redirect.searchParams.has('token');
        if (!neonInit && redirect.origin !== 'https://accounts.google.com') throw new Error('Unexpected OAuth provider');
        data = { url: redirect.href };
      }
      const setCookies = response.headers.getSetCookie().filter(part => part.startsWith(cookiePrefix)).map(part =>
        part.replace(/;\s*(?:Domain|Path|SameSite)=[^;]*|;\s*Partitioned\b/gi, '') + '; Path=/api/neon-auth; SameSite=Lax');
      if (setCookies.length) reply.header('Set-Cookie', setCookies);
      const retryAfter = response.headers.get('retry-after');
      if (retryAfter) reply.header('Retry-After', retryAfter);
      return reply.code(response.status).type('application/json').send(JSON.stringify(data));
    } catch {
      throw new HttpError(502, 'Could not reach sign-in. Try again shortly.');
    }
  }

  return { viewer, proxy };
}
