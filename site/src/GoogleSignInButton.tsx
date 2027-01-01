import { useEffect, useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { send } from './community';

type GoogleIdentity = {
  initialize: (options: {
    client_id: string;
    nonce: string;
    callback: (response: { credential?: string }) => void;
    ux_mode: 'popup';
    use_fedcm_for_button: boolean;
  }) => void;
  renderButton: (element: HTMLElement, options: {
    type: 'standard';
    theme: 'outline' | 'filled_black';
    size: 'large';
    text: 'continue_with';
    width: number;
  }) => void;
};

let scriptLoad: Promise<GoogleIdentity> | undefined;

function loadGoogle() {
  return scriptLoad ??= new Promise<GoogleIdentity>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    const fail = () => {
      script.remove();
      reject(new Error('Could not load Google sign-in.'));
    };
    const timeout = window.setTimeout(fail, 8000);
    script.onload = () => {
      window.clearTimeout(timeout);
      const identity = (window as Window & { google?: { accounts?: { id?: GoogleIdentity } } }).google?.accounts?.id;
      if (identity) resolve(identity);
      else fail();
    };
    script.onerror = () => { window.clearTimeout(timeout); fail(); };
    document.head.append(script);
  }).catch(error => {
    scriptLoad = undefined;
    throw error;
  });
}

type Challenge = { clientId: null } | { clientId: string; nonce: string };

export function GoogleSignInButton({ busy, submitting, onLegacy, onCredential }: {
  busy: boolean;
  submitting: boolean;
  onLegacy: () => void;
  onCredential: (credential: string) => Promise<boolean>;
}) {
  const button = useRef<HTMLDivElement>(null);
  const callback = useRef({ busy, onCredential });
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'legacy' | 'error'>('loading');

  useEffect(() => { callback.current = { busy, onCredential }; }, [busy, onCredential]);

  useEffect(() => {
    const controller = new AbortController();
    const element = button.current!;
    const slot = element.parentElement!;
    let resize: ResizeObserver | undefined;
    let themeChanges: MutationObserver | undefined;
    const retry = () => {
      if (controller.signal.aborted) return;
      setStatus('loading');
      setAttempt(value => value + 1);
    };
    async function setup() {
      const challenge = await send<Challenge>('/api/neon-auth/google/challenge', 'POST', {}, controller.signal);
      if (controller.signal.aborted) return;
      if (!challenge.clientId) return setStatus('legacy');
      const google = await loadGoogle();
      if (controller.signal.aborted) return;
      let used = false;
      google.initialize({
        client_id: challenge.clientId, nonce: challenge.nonce, ux_mode: 'popup', use_fedcm_for_button: true,
        callback: ({ credential }) => {
          if (!credential || used || controller.signal.aborted || callback.current.busy) return;
          used = true;
          void callback.current.onCredential(credential).then(signedIn => { if (!signedIn) retry(); });
        },
      });
      let lastWidth = 0;
      let lastTheme: 'outline' | 'filled_black' | undefined;
      function render() {
        const width = Math.min(400, Math.floor(slot.getBoundingClientRect().width));
        const theme = document.documentElement.dataset.theme === 'dark' ? 'filled_black' : 'outline';
        if (width <= 0 || (width === lastWidth && theme === lastTheme)) return;
        lastWidth = width;
        lastTheme = theme;
        try {
          element.replaceChildren();
          google.renderButton(element, { type: 'standard', theme, size: 'large', text: 'continue_with', width });
          setStatus('ready');
        } catch {
          setStatus('error');
        }
      }
      resize = new ResizeObserver(render);
      resize.observe(slot);
      themeChanges = new MutationObserver(render);
      themeChanges.observe(document.documentElement, { attributeFilter: ['data-theme'] });
      render();
    }
    void setup().catch(() => { if (!controller.signal.aborted) setStatus('error'); });
    return () => {
      controller.abort();
      resize?.disconnect();
      themeChanges?.disconnect();
      element.replaceChildren();
    };
  }, [attempt]);

  const working = status === 'loading' || submitting;
  const message = submitting ? 'Signing in with Google…' : 'Loading Google sign-in…';
  return <>
    <div className="auth-google-wrap" aria-busy={working}>
      <div ref={button} className="auth-google-render" inert={busy || status !== 'ready'} hidden={status !== 'ready' || submitting} />
      {working ? <div className="auth-google auth-google-progress" aria-hidden="true">
        <LoaderCircle size={18} aria-hidden="true" />{message}
      </div> : status !== 'ready' && <button className="auth-google" type="button" disabled={busy} onClick={() => {
        if (status === 'legacy') onLegacy();
        else { setStatus('loading'); setAttempt(value => value + 1); }
      }}>
        {status === 'legacy' && <img src="/google-mark.png" width={18} height={18} alt="" />}
        {status === 'error' ? 'Retry Google sign-in' : 'Continue with Google'}
      </button>}
    </div>
    <span className="auth-sr-only" role="status">{working ? message : ''}</span>
  </>;
}
