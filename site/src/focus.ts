export const FOCUS_KEY = 'memeify:focus';
export const DAILY_LIMIT_MS = 2 * 60 * 60 * 1000;
export const FOCUS_QUOTES = [
  'Begin, the rest is easy.',
  'Screw the finish line. Focus on the starting line.',
  'Let go or get dragged.',
  "Quit playing the victim, it's not even a real instrument.",
  'Expectation is premeditated resentment.',
  '“Being poor is hard, going to college and working is hard. Choose your hard”.',
  "All I have in this world is my balls and my word, and I don't break 'em for nobody.",
  '"Most people are other people. Their thoughts are someone else\'s opinions, their lives a mimicry, their passions a quotation."',
  'No quote works until you start working.',
  "Everyone raise your hand, good, now raise it a little higher, think - why didn't you go 100% the first time?",
  "Your love makes me strong, you're hate makes me unstoppable",
];

export interface FocusState {
  enabled: boolean;
  day: string;
  usedMs: number;
  countedUntil: number;
  alerted: boolean;
}

export function localDay(now: number) {
  const date = new Date(now);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

export function readFocus(value: unknown, now = Date.now()): FocusState {
  const input = value && typeof value === 'object' ? value as Partial<FocusState> : {};
  const today = input.day === localDay(now);
  return {
    enabled: input.enabled === true,
    day: localDay(now),
    usedMs: today && Number.isFinite(input.usedMs) ? Math.max(0, Math.min(DAILY_LIMIT_MS, input.usedMs!)) : 0,
    countedUntil: today && Number.isFinite(input.countedUntil) ? Math.max(0, Math.min(now, input.countedUntil!)) : 0,
    alerted: today && input.alerted === true,
  };
}

export function addFocusTime(previous: FocusState, from: number, now: number): FocusState {
  const state = readFocus(previous, now);
  if (!state.enabled) return state;
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const start = Math.max(from, midnight.getTime(), state.countedUntil);
  return { ...state, usedMs: Math.min(DAILY_LIMIT_MS, state.usedMs + Math.max(0, now - start)), countedUntil: now };
}
