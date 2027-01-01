import '@fontsource/google-sans/latin-500.css';
import { useState, type FormEvent } from 'react';
import { ArrowLeft, Eye, EyeOff } from 'lucide-react';
import { send, type Account } from './community';
import { Modal } from './Modal';
import { FocusSettingsButton } from './FocusMode';
import { GoogleSignInButton } from './GoogleSignInButton';
import { clearNeonAccount, continueWithGoogle, emailCode, loadNeonAccount, neonAuth } from './neon-auth';

type Step = 'sign-in' | 'sign-up' | 'verify' | 'forgot' | 'reset';
const titles: Record<Step, string> = {
  'sign-in': 'Sign in to Moxio',
  'sign-up': 'Step into a world of memes',
  verify: 'Verify your email',
  forgot: 'Forgot your password?',
  reset: 'Reset your password',
};

export function NeonAccountDialog({ initialError, onAccount, onClose, onOpenFocus }: {
  initialError?: string;
  onAccount: (account: Account) => void;
  onClose: () => void;
  onOpenFocus?: () => void;
}) {
  const [step, setStep] = useState<Step>('sign-in');
  const [email, setEmail] = useState('');
  const [pending, setPending] = useState<'email' | 'google' | null>(null);
  const [error, setError] = useState(initialError ?? '');
  const [status, setStatus] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  function change(next: Step, message = '') {
    setStep(next);
    setShowPassword(false);
    setError('');
    setStatus(message);
  }

  async function complete() {
    const account = await loadNeonAccount(true);
    if (account) onAccount(account);
  }

  async function run(action: () => Promise<void>, method: 'email' | 'google' = 'email') {
    if (pending) return false;
    setPending(method);
    setError('');
    try { await action(); return true; }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not complete sign-in.'); return false; }
    finally { setPending(null); }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const address = email.trim();
    const password = String(fields.get('password') ?? '');
    const otp = String(fields.get('otp') ?? '');
    void run(async () => {
      const auth = neonAuth();
      switch (step) {
        case 'sign-in': {
          const { error } = await auth.signIn.email({ email: address, password });
          if (error?.code === 'EMAIL_NOT_VERIFIED') {
            change('verify');
            return;
          }
          if (error) throw new Error(error.message ?? 'Could not sign in.');
          await complete();
          break;
        }
        case 'sign-up': {
          const { error } = await auth.signUp.email({ email: address, password, name: 'Moxio member' });
          if (error) throw new Error(error.message ?? 'Could not create your account.');
          change('verify');
          break;
        }
        case 'verify': {
          const { error } = await emailCode('verify-email', { email: address, otp });
          if (error) throw new Error(error.message ?? 'Could not verify that code.');
          const session = await auth.getSession();
          if (session.data?.user.emailVerified) await complete();
          else change('sign-in', 'Email verified. Sign in to continue.');
          break;
        }
        case 'forgot': {
          const { error } = await emailCode('request-password-reset', { email: address });
          if (error) throw new Error(error.message ?? 'Could not request a reset code.');
          change('reset');
          break;
        }
        case 'reset': {
          const { error } = await emailCode('reset-password', { email: address, otp, password });
          if (error) throw new Error(error.message ?? 'Could not reset your password.');
          change('sign-in', 'Password updated. Sign in with your new password.');
        }
      }
    });
  }

  const needsCode = step === 'verify' || step === 'reset';
  const newPassword = step === 'sign-up' || step === 'reset';
  const entry = step === 'sign-in' || step === 'sign-up';
  const busy = pending !== null;
  const button = {
    'sign-in': 'Sign in', 'sign-up': 'Create account', verify: 'Verify email', forgot: 'Send reset code', reset: 'Reset password',
  }[step];

  return <Modal title={titles[step]} className="auth-dialog login-dialog" focusTitle
    mark={<img className="auth-mark" src="/memeify-cat.webp" width={44} height={44} alt="" />}
    onClose={() => { if (!pending) onClose(); }}>
    {entry && <>
      <p className="auth-intro">{step === 'sign-up'
        ? 'Save the memes that make you laugh and come back whenever you need a lift.'
        : 'Your email stays private.'}</p>
      <GoogleSignInButton busy={busy} submitting={pending === 'google'}
        onLegacy={() => void run(continueWithGoogle, 'google')}
        onCredential={credential => run(async () => {
          const { account } = await send<{ account: Account }>('/api/neon-auth/google/credential', 'POST', { credential });
          clearNeonAccount();
          onAccount(account);
        }, 'google')} />
      <div className="auth-divider">or use email</div>
    </>}
    {step === 'forgot' && <p className="auth-intro">Enter the email you use to sign in.</p>}
    {step === 'verify' && <p className="auth-intro">Enter the 6-digit code sent to <strong>{email}</strong>.</p>}
    {step === 'reset' && <p className="auth-intro">If an account uses <strong>{email}</strong>, you’ll receive a reset code.</p>}
    <form key={step} className="auth-form" onSubmit={submit} aria-busy={pending === 'email'}>
      {!needsCode && <label className="auth-field">Email<input name="email" type="email" autoComplete="email" maxLength={254} required
        placeholder="you@example.com" value={email} onChange={event => setEmail(event.target.value)} /></label>}
      {needsCode && <label className="auth-field">Email code<input className="auth-code" name="otp" inputMode="numeric" autoComplete="one-time-code"
        pattern="[0-9]{6}" maxLength={6} required placeholder="000000" /></label>}
      {(step === 'sign-in' || newPassword) && <div className="auth-password">
        <div className="auth-label">
          <label htmlFor="memeify-auth-password">{newPassword ? 'New password' : 'Password'}</label>
          {step === 'sign-in' && <button className="text-button" type="button" disabled={busy}
            onClick={() => change('forgot')}>Forgot password?</button>}
        </div>
        <div className="auth-password-input">
          <input id="memeify-auth-password" name="password" type={showPassword ? 'text' : 'password'}
            placeholder={newPassword ? 'At least 12 characters' : undefined} aria-describedby={newPassword ? 'memeify-password-rules' : undefined}
            autoComplete={newPassword ? 'new-password' : 'current-password'} minLength={newPassword ? 12 : undefined} maxLength={128} required />
          <button className="auth-password-toggle" type="button" aria-label={showPassword ? 'Hide password' : 'Show password'}
            onClick={() => setShowPassword(value => !value)}>
            {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
          </button>
        </div>
        {newPassword && <span className="auth-sr-only" id="memeify-password-rules">Use at least 12 characters.</span>}
      </div>}
      {status && <p className="auth-status" role="status">{status}</p>}
      {error && <p className="auth-error" role="alert">{error}</p>}
      <button type="submit" className="button button-accent auth-submit" disabled={busy}>{pending === 'email' ? 'Please wait…' : button}</button>
    </form>
    <div className="auth-footer">
      {entry ? <>
        <span>{step === 'sign-in' ? 'New here?' : 'Already have an account?'}</span>
        <button className="text-button" type="button" disabled={busy}
          onClick={() => change(step === 'sign-in' ? 'sign-up' : 'sign-in')}>{step === 'sign-in' ? 'Create an account' : 'Sign in'}</button>
      </> : <>
        <button className="text-button" type="button" disabled={busy} onClick={() => change('sign-in')}>
          <ArrowLeft size={15} aria-hidden="true" /> Back to sign in
        </button>
        {step === 'verify' && <button className="text-button" type="button" disabled={busy} onClick={() => void run(async () => {
          const { error } = await emailCode('send-verification-otp', { email: email.trim(), type: 'email-verification' });
          if (error) throw new Error(error.message ?? 'Could not resend the code.');
          setStatus('A new verification code was sent.');
        })}>Resend code</button>}
      </>}
    </div>
    {entry && onOpenFocus && <FocusSettingsButton onClick={onOpenFocus} disabled={busy} />}
  </Modal>;
}
