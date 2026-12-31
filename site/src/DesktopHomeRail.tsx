import { useEffect, useState } from 'react';
import { ArrowRight, Shuffle, Trophy, UserRound } from 'lucide-react';
import { profilePath, request } from './community';
import { ProfileAvatar } from './ProfileAvatar';
import { LoadingSkeleton } from './Skeleton';

interface Standing {
  id: string;
  handle: string;
  avatarId?: string;
  points: number;
  rank: number;
}

let cachedStandings: { entries: Standing[]; expiresAt: number } | undefined;

export function DesktopHomeRail({ canSurprise, onSurprise, onLeaderboard }: {
  canSurprise: boolean;
  onSurprise: () => void;
  onLeaderboard: () => void;
}) {
  const [entries, setEntries] = useState(() => cachedStandings?.expiresAt && cachedStandings.expiresAt > Date.now()
    ? cachedStandings.entries : null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (cachedStandings && cachedStandings.expiresAt > Date.now()) return;
    const controller = new AbortController();
    request<{ entries: Standing[]; endsAt: string } | { preview: true }>('/api/leaderboard', {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(9000)]),
    }).then(data => {
      if (controller.signal.aborted) return;
      const leaders = 'preview' in data ? [] : data.entries.slice(0, 3);
      const minuteFromNow = Date.now() + 60_000;
      const expiresAt = 'preview' in data ? minuteFromNow : Math.min(minuteFromNow, Date.parse(data.endsAt));
      cachedStandings = { entries: leaders, expiresAt };
      setEntries(leaders);
    }).catch(() => { if (!controller.signal.aborted) setUnavailable(true); });
    return () => controller.abort();
  }, []);

  return <aside className="desktop-home-rail" aria-label="Discover memes and creators">
    <button className="button button-accent home-surprise" type="button" disabled={!canSurprise} onClick={onSurprise}>
      <Shuffle size={21} aria-hidden="true" /> Surprise me
    </button>
    <section className="home-standings" aria-labelledby="home-standings-heading">
      <h2 id="home-standings-heading"><Trophy size={21} aria-hidden="true" /> Weekly leaderboard</h2>
      {entries?.length ? <ol className="home-standings-list">
        {entries.map(entry => <li key={entry.id} value={entry.rank}>
          <a href={profilePath(entry.id)} title={`@${entry.handle}`}>
            <span className="home-standing-avatar" aria-hidden="true">
              {entry.avatarId ? <ProfileAvatar id={entry.avatarId} /> : <UserRound size={16} />}
            </span>
            <span className="home-standing-handle">@{entry.handle}</span>
          </a>
          <strong>{entry.points.toLocaleString()} <span className="feed-heading-hidden">points</span></strong>
        </li>)}
      </ol> : unavailable || entries
        ? <p className="home-standings-note">{unavailable ? 'Standings are temporarily unavailable.' : 'No ranked creators this week.'}</p>
        : <LoadingSkeleton label="Loading weekly standings…" className="home-standings-skeleton">
          {[0, 1, 2].map(row => <div key={row}><span className="skeleton skeleton-avatar" /><span className="skeleton skeleton-line" /></div>)}
        </LoadingSkeleton>}
      <a className="home-standings-link" href="/leaderboard" onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onLeaderboard();
      }}>View leaderboard <ArrowRight size={17} aria-hidden="true" /></a>
    </section>
  </aside>;
}
