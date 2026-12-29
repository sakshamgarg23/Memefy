import { useEffect, useRef, useState } from 'react';
import { Timer } from 'lucide-react';
import { Modal } from './Modal';
import { addFocusTime, DAILY_LIMIT_MS, FOCUS_KEY, FOCUS_QUOTES, readFocus, type FocusState } from './focus';
import { stored } from './community';
import './focus.css';

export function FocusMode({ onLimit, onOpen }: { onLimit: () => void; onOpen?: () => void }) {
  const [state, setState] = useState(() => readFocus(stored(FOCUS_KEY, null)));
  const [settings, setSettings] = useState(false);
  const [reminder, setReminder] = useState(false);
  const [quote, setQuote] = useState('');
  const [storageError, setStorageError] = useState(false);
  const [soundReady, setSoundReady] = useState(false);
  const current = useRef(state);
  const audio = useRef<AudioContext | null>(null);
  const limitHandler = useRef(onLimit);
  limitHandler.current = onLimit;

  async function unlockSound() {
    try {
      audio.current ??= new AudioContext();
      await audio.current.resume();
      setSoundReady(audio.current.state === 'running');
    } catch { setSoundReady(false); }
  }

  function alarm() {
    const context = audio.current;
    if (!context || context.state !== 'running') {
      setSoundReady(false);
      return;
    }
    for (let index = 0; index < 3; index++) {
      const start = context.currentTime + index * 0.35;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = 880;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.08, start + 0.015);
      gain.gain.linearRampToValueAtTime(0, start + 0.18);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.2);
      oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
    }
  }

  async function update(mutate: (value: FocusState) => FocusState) {
    const commit = () => {
      let saved = current.current;
      try {
        const raw = localStorage.getItem(FOCUS_KEY);
        if (raw) saved = readFocus(JSON.parse(raw));
      } catch { setStorageError(true); }
      let next = mutate(readFocus(saved));
      const reached = next.enabled && next.usedMs >= DAILY_LIMIT_MS && !next.alerted;
      if (reached) next = { ...next, alerted: true };
      if (JSON.stringify(next) !== JSON.stringify(saved)) {
        try { localStorage.setItem(FOCUS_KEY, JSON.stringify(next)); }
        catch { setStorageError(true); }
      }
      current.current = next;
      setState(next);
      if (reached) {
        document.querySelectorAll('video').forEach((video) => video.pause());
        limitHandler.current();
        setSettings(false);
        setQuote(FOCUS_QUOTES[Math.floor(Math.random() * FOCUS_QUOTES.length)]);
        setReminder(true);
        alarm();
      }
    };
    if (navigator.locks) await navigator.locks.request(FOCUS_KEY, commit);
    else commit();
  }

  // Keep the interval stable while its callbacks see the latest component state.
  const persist = useRef(update);
  persist.current = update;

  useEffect(() => {
    let last = performance.now();
    let active = document.visibilityState === 'visible' && document.hasFocus();
    function tick() {
      const time = performance.now();
      const elapsed = Math.max(0, Math.min(5000, time - last));
      last = time;
      const count = active && current.current.enabled;
      active = document.visibilityState === 'visible' && document.hasFocus();
      const now = Date.now();
      void persist.current((saved) => count ? addFocusTime(saved, now - elapsed, now) : readFocus(saved, now));
    }
    function sync(event: StorageEvent) {
      if (event.key !== FOCUS_KEY && event.key !== null) return;
      const next = readFocus(stored(FOCUS_KEY, null));
      if (next.enabled !== current.current.enabled) last = performance.now();
      current.current = next;
      setState(next);
    }
    const interval = window.setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('focus', tick);
    window.addEventListener('blur', tick);
    window.addEventListener('pagehide', tick);
    window.addEventListener('storage', sync);
    document.addEventListener('pointerdown', unlockSound, { once: true });
    document.addEventListener('keydown', unlockSound, { once: true });
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('focus', tick);
      window.removeEventListener('blur', tick);
      window.removeEventListener('pagehide', tick);
      window.removeEventListener('storage', sync);
      document.removeEventListener('pointerdown', unlockSound);
      document.removeEventListener('keydown', unlockSound);
      void audio.current?.close();
    };
  }, []);

  const minutesLeft = Math.ceil((DAILY_LIMIT_MS - state.usedMs) / 60_000);
  const remaining = minutesLeft >= 60 ? `${Math.floor(minutesLeft / 60)}h ${minutesLeft % 60}m left` : `${minutesLeft}m left`;

  return <>
    <button type="button" className="focus-button" aria-label="Focus mode settings" onClick={() => { void unlockSound(); onOpen?.(); setSettings(true); }}>
      <Timer size={19} aria-hidden="true" /> <span>Focus <small>{state.enabled ? remaining : 'Off'}</small></span>
    </button>
    {settings && <Modal title="Focus mode" onClose={() => setSettings(false)} className="focus-modal">
      <div className="focus-content">
        <p>Give yourself two hours of Memeify a day. When your time is up, videos pause and a reminder asks you to take a break.</p>
        <label className="focus-toggle">
          <span>Daily two-hour reminder</span>
          <input type="checkbox" role="switch" checked={state.enabled} onChange={(event) => {
            const enabled = event.target.checked;
            void unlockSound();
            void update((saved) => ({ ...saved, enabled }));
          }} />
        </label>
        <div className="focus-progress">
          <span>{Math.floor(state.usedMs / 60_000)} of 120 minutes used today</span>
          <progress value={state.usedMs} max={DAILY_LIMIT_MS} aria-label="Daily Memeify time used" />
        </div>
        <p className="muted">Counts while Memeify is visible and focused. Progress is saved in this browser and resets at midnight. Turning it off keeps today’s total.</p>
        {storageError && <p role="alert" className="form-error">Your browser is blocking saved progress. This timer will only last for this visit.</p>}
        {state.enabled && !soundReady && <p className="muted">Sound is unavailable. The on-screen reminder will still appear.</p>}
        <button className="button" type="button" onClick={async () => { await unlockSound(); alarm(); }}>Test alarm</button>
      </div>
    </Modal>}
    {reminder && <Modal title="Your two hours are up." className="focus-modal" onClose={() => setReminder(false)}>
      <div className="focus-content">
        <p>You’ve reached today’s scrolling limit. Pause here and give your next two hours to something that matters to you.</p>
        <blockquote>{quote}</blockquote>
        <p className="muted">Your daily allowance resets at midnight.</p>
        <button type="button" className="button button-accent" onClick={() => setReminder(false)}>I’m taking a break</button>
      </div>
    </Modal>}
  </>;
}
