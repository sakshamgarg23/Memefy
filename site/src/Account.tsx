import { useState, type FormEvent } from 'react';
import { type Account, profilePath, request, send } from './community';
import { Modal } from './Modal';

function MailboxFields() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  return <>
    <label>Email for verification<input name="email" type="email" autoComplete="email" maxLength={254}
      value={email} required onChange={event => { setEmail(event.target.value); setMessage(''); }} /></label>
    <button type="button" className="button" disabled={busy || !email.trim()} onClick={async () => {
      setBusy(true);
      try {
        await send('/api/account/mailbox/code', 'POST', { email: email.trim() });
        setMessage('Check your inbox for a code. It expires in 10 minutes.');
      } catch (reason) { setMessage((reason as Error).message); }
      finally { setBusy(false); }
    }}>{busy ? 'Sending…' : 'Send verification code'}</button>
    {message && <p role="status" className="muted">{message}</p>}
    <label>Email code<input name="code" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false}
      required minLength={16} maxLength={16} /></label>
  </>;
}

function SignInId({ value }: { value: string }) {
  const [message, setMessage] = useState('');
  return <>
    <label>Private sign-in ID<input readOnly value={value} onFocus={(event) => event.currentTarget.select()} /></label>
    <button className="button" type="button" onClick={async () => {
      try { await navigator.clipboard.writeText(value); setMessage('Sign-in ID copied.'); }
      catch { setMessage('Select the sign-in ID above to copy it.'); }
    }}>Copy sign-in ID</button>
    {message && <p className="muted" role="status">{message}</p>}
  </>;
}

export function AccountDialog({ available, onAccount, onClose }: {
  available: boolean;
  onAccount: (account: Account) => void;
  onClose: () => void;
}) {
  const [register, setRegister] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [created, setCreated] = useState<Account | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError('');
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const result = await send<{ account: Account }>(`/api/account/${register ? 'register' : 'login'}`, 'POST', data);
      if (register) setCreated(result.account);
      else onAccount(result.account);
    } catch (reason) { setError((reason as Error).message); }
    finally { setPending(false); }
  }

  if (!available) return <Modal title="Sign in" className="login-dialog" focusTitle onClose={onClose}>
    <p>This local demo is for browsing memes. To sign in or create an account, open the hosted Preview.</p>
  </Modal>;

  if (created) return <Modal title={`Welcome, ${created.handle}!`} className="login-dialog" focusTitle onClose={() => onAccount(created)}>
    <div className="composer-form">
      <p>Save this private ID with your password. You’ll use it to sign in. Other people see your anonymous username.</p>
      {created.loginId && <SignInId value={created.loginId} />}
      <button className="button button-accent" type="button" onClick={() => onAccount(created)}>Continue</button>
    </div>
  </Modal>;

  return (
    <Modal title={register ? 'Create an account' : 'Sign in'} className="login-dialog" focusTitle onClose={() => { if (!pending) onClose(); }}>
      <form className="composer-form" onSubmit={submit}>
        {register && <MailboxFields />}
        {!register && <label>Sign-in ID<input name="loginId" minLength={3} maxLength={40} required autoComplete="username" autoCapitalize="none" /></label>}
        <label>Password <input name="password" type="password" minLength={12} maxLength={128} required autoComplete={register ? 'new-password' : 'current-password'} /></label>
        {register && <p className="muted">Use 12 or more characters. We’ll assign your username and give you a private sign-in ID to save.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button type="submit" className="button button-accent" disabled={pending}>{register ? 'Create account' : 'Sign in'}</button>
        <button className="text-button" type="button" disabled={pending} onClick={() => { setError(''); setRegister(!register); }}>
          {register ? 'Already have an account? Sign in' : 'Create an account'}
        </button>
      </form>
    </Modal>
  );
}

export function AccountSettings({ account, onAccount, onSignOut, onClose }: {
  account: Account;
  onAccount: (account: Account) => void;
  onSignOut: () => void;
  onClose: () => void;
}) {
  const [handle, setHandle] = useState(account.handle);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);

  async function submit(check: boolean) {
    setPending(true);
    setMessage('');
    setError(false);
    try {
      if (check) {
        const result = await request<{ available: boolean; message: string }>(`/api/account/username?handle=${encodeURIComponent(handle.trim())}`);
        setMessage(result.message);
        setError(!result.available);
      } else {
        const result = await send<{ account: Account }>('/api/account/username', 'PUT', { handle });
        onAccount(result.account);
        setHandle(result.account.handle);
        setMessage('Username updated.');
      }
    } catch (reason) {
      setMessage((reason as Error).message);
      setError(true);
    } finally { setPending(false); }
  }

  return <Modal title="Account settings" onClose={onClose}>
    {!account.verified && <form className="composer-form" onSubmit={async (event) => {
      event.preventDefault();
      if (pending) return;
      const fields = Object.fromEntries(new FormData(event.currentTarget));
      setPending(true);
      try {
        const result = await send<{ account: Account }>('/api/account/mailbox/verify', 'POST', fields);
        onAccount(result.account); setMessage('Email verified.'); setError(false);
      } catch (reason) { setMessage((reason as Error).message); setError(true); }
      finally { setPending(false); }
    }}>
      <p>Verify your email to give Moxies, save memes and earn leaderboard points. Your profile stays anonymous.</p>
      <MailboxFields />
      <button className="button button-accent" type="submit" disabled={pending}>Verify email</button>
    </form>}
    <form className="composer-form" onSubmit={(event) => { event.preventDefault(); void submit(false); }}>
      <label>Public username<input value={handle} minLength={3} maxLength={28} required disabled={pending}
        onChange={(event) => { setHandle(event.target.value); setMessage(''); }} /></label>
      <div className="comment-form-actions">
        <button className="button" type="button" disabled={pending || !handle.trim()} onClick={() => void submit(true)}>Check availability</button>
        <button className="button button-accent" type="submit" disabled={pending || handle.trim() === account.handle}>Save username</button>
      </div>
      {message && <p className={error ? 'form-error' : 'muted'} role={error ? 'alert' : 'status'}>{message}</p>}
      {account.loginId && <SignInId value={account.loginId} />}
      <div className="comment-form-actions">
        <a className="button" href={profilePath(account.id)} onClick={onClose}>View public profile</a>
        <button className="button" type="button" onClick={onSignOut}>Sign out</button>
      </div>
    </form>
  </Modal>;
}
