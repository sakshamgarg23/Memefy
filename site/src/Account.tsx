import { useState, type FormEvent } from 'react';
import { LogOut } from 'lucide-react';
import { type Account, send } from './community';
import { Modal } from './Modal';
import { FocusSettingsButton } from './FocusMode';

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

export function AccountDialog({ available, onAccount, onClose, onOpenFocus }: {
  available: boolean;
  onAccount: (account: Account) => void;
  onClose: () => void;
  onOpenFocus?: () => void;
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
    {onOpenFocus && <FocusSettingsButton onClick={onOpenFocus} />}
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
      {onOpenFocus && <FocusSettingsButton onClick={onOpenFocus} disabled={pending} />}
    </Modal>
  );
}

export function AccountSettings({ account, onAccount, onSignOut }: {
  account: Account;
  onAccount: (account: Account) => void;
  onSignOut: () => Promise<void>;
}) {
  const [handle, setHandle] = useState(account.handle);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);

  const nextChange = account.usernameChangeAfter;
  const locked = nextChange != null && nextChange > Date.now();
  const label = locked ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(nextChange) : '';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || locked || handle.trim() === account.handle) return;
    setPending(true);
    setMessage('');
    setError(false);
    try {
      const result = await send<{ account: Account }>('/api/account/username', 'PUT', { handle });
      onAccount(result.account);
      setHandle(result.account.handle);
      setMessage('Username updated.');
    } catch (reason) {
      setMessage((reason as Error).message);
      setError(true);
    } finally { setPending(false); }
  }

  return <section className="post profile-settings" aria-labelledby="profile-settings" data-clarity-mask="true">
    <h1 id="profile-settings">Account settings</h1>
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
    <form className="composer-form" onSubmit={submit}>
      <div className="profile-setting-row">
        <label>Username<input value={handle} minLength={3} maxLength={28} required readOnly={locked} disabled={pending}
          aria-describedby="username-timing" autoCapitalize="none" spellCheck={false}
          onChange={(event) => { setHandle(event.target.value); setMessage(''); }} /></label>
        <button className="button button-accent" type="submit"
          disabled={pending || locked || !handle.trim() || handle.trim() === account.handle}>Save</button>
      </div>
      <p className="muted" id="username-timing">{locked ? `Next change ${label}` : 'Change your username once every 30 days.'}</p>
    </form>
    {message && <p className={error ? 'form-error' : 'muted'} role={error ? 'alert' : 'status'}>{message}</p>}
    {account.loginId && <details className="profile-login-id">
      <summary>Private sign-in ID</summary>
      <div className="composer-form"><SignInId value={account.loginId} /></div>
    </details>}
    <button className="button profile-sign-out" type="button" disabled={pending} onClick={async () => {
      setPending(true);
      try { await onSignOut(); } finally { setPending(false); }
    }}><LogOut size={16} aria-hidden="true" /> Sign out</button>
  </section>;
}
