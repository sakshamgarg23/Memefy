import { createAuthClient } from '@neon/auth';
import { BetterAuthVanillaAdapter } from '@neon/auth/vanilla/adapters';
import { request, send, setAccountTokenProvider, type Account } from './community';

const createClient = () => createAuthClient(new URL('/api/neon-auth', location.origin).href, {
  adapter: BetterAuthVanillaAdapter({
    fetchOptions: { credentials: 'same-origin', headers: { 'X-Memeify-Request': '1' } },
  }),
});
let client: ReturnType<typeof createClient> | undefined;
export const neonAuth = () => client ??= createClient();

export async function continueWithGoogle() {
  const { data, error } = await neonAuth().$fetch<{ url: string }>('/sign-in/social', {
    method: 'POST', body: { provider: 'google' },
  });
  if (error || !data?.url) throw new Error('Could not open Google sign-in. Try again.');
  const target = new URL(data.url);
  const neonInit = target.protocol === 'https:' && target.hostname.endsWith('.neon.tech')
    && target.pathname.endsWith('/auth/sign-in/social/init');
  if (!neonInit && target.origin !== 'https://accounts.google.com') throw new Error('Could not open Google sign-in. Try again.');
  location.assign(target.href);
}

export function emailCode(path: 'verify-email' | 'send-verification-otp' | 'request-password-reset' | 'reset-password',
  body: { email: string; otp?: string; password?: string; type?: 'email-verification' }) {
  return neonAuth().$fetch('/email-otp/' + path, { method: 'POST', body });
}

let token: { value: string; until: number } | undefined;
let pending: Promise<string | null> | undefined;

function fetchToken() {
  if (token && token.until > Date.now()) return Promise.resolve(token.value);
  return pending ??= neonAuth().$fetch<{ token: string }>('/token', { method: 'GET' }).then(({ data }) => {
    if (!data?.token) return null;
    token = { value: data.token, until: Date.now() + 60_000 };
    return data.token;
  }).catch(() => null).finally(() => { pending = undefined; });
}

export async function loadNeonAccount(provision = false, accountAlreadyChecked = false) {
  if (!provision && !accountAlreadyChecked) {
    const { account } = await request<{ account: Account | null }>('/api/account');
    if (account) return account;
  }
  if (!provision) {
    const session = await neonAuth().getSession();
    if (!session.data?.user.emailVerified) return null;
  }
  token = undefined;
  setAccountTokenProvider(fetchToken);
  try {
    const { account } = provision
      ? await send<{ account: Account }>('/api/account/neon/sync', 'POST', {})
      : await request<{ account: Account | null }>('/api/account');
    if (account) return account;
    return (await send<{ account: Account }>('/api/account/neon/sync', 'POST', {})).account;
  } catch (error) {
    clearNeonAccount();
    throw error;
  }
}

export function clearNeonAccount() {
  token = undefined;
  setAccountTokenProvider();
}
