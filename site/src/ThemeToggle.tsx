import { useEffect, useLayoutEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';

type Theme = 'light' | 'dark';
const THEME_KEY = 'memeify:theme';
const SYSTEM_QUERY = '(prefers-color-scheme: dark)';

function readPreference(): Theme | null {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return saved === 'light' || saved === 'dark' ? saved : null;
  } catch {
    return null;
  }
}

export function ThemeToggle({ showLabel = false }: { showLabel?: boolean }) {
  const [preference, setPreference] = useState(readPreference);
  const [systemTheme, setSystemTheme] = useState<Theme>(() => matchMedia(SYSTEM_QUERY).matches ? 'dark' : 'light');
  const theme = preference ?? systemTheme;
  const dark = theme === 'dark';
  const Icon = dark ? Sun : Moon;

  useEffect(() => {
    const query = matchMedia(SYSTEM_QUERY);
    const syncSystem = () => setSystemTheme(query.matches ? 'dark' : 'light');
    function syncStorage(event: StorageEvent) {
      if (event.key === THEME_KEY || event.key === null) setPreference(readPreference());
    }
    syncSystem();
    query.addEventListener('change', syncSystem);
    window.addEventListener('storage', syncStorage);
    return () => {
      query.removeEventListener('change', syncSystem);
      window.removeEventListener('storage', syncStorage);
    };
  }, []);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    const color = getComputedStyle(root).getPropertyValue('--paper').trim();
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
  }, [theme]);

  function toggle() {
    const next = dark ? 'light' : 'dark';
    setPreference(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // The toggle still works for the current page.
    }
  }

  return (
    <button type="button" className={`${showLabel ? 'button' : 'icon-button'} theme-toggle`} aria-label="Dark mode" aria-pressed={dark}
      title={dark ? 'Switch to light mode' : 'Switch to dark mode'} onClick={toggle}>
      <Icon size={19} aria-hidden="true" />
      {showLabel && <span>Dark mode</span>}
    </button>
  );
}
