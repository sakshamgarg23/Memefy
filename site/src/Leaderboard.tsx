import { useEffect, useState } from 'react';
import { ArrowUpRight, Bookmark, Medal, ThumbsUp } from 'lucide-react';
import { type Account, profilePath, request } from './community';
import { LoadingSkeleton } from './Skeleton';
import './leaderboard.css';

interface Entry { id: string; handle: string; rank: number; points: number; saves: number; moxies: number }
interface Period { startsAt: string; endsAt: string; entries: Entry[] }
interface Board extends Period {
  mine: Entry | null;
  unlocked: boolean | null;
  updatedAt: string;
  winners: { week: Period; month: Period };
}
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' });
function range(period: Period) {
  return day.format(new Date(period.startsAt)) + ' – ' + day.format(new Date(Date.parse(period.endsAt) - 1));
}

function Winner({ label, period }: { label: string; period?: Period }) {
  return <section className="lb-award">
    <h3>{label}</h3>
    {period && <small>{range(period)}</small>}
    {period?.entries.length ? <ul>{period.entries.map(entry => <li key={entry.id}>
      <a href={profilePath(entry.id)}>@{entry.handle}</a><b>{entry.points} pts</b>
    </li>)}</ul> : <p>{period ? 'No winner this period.' : 'No results yet.'}</p>}
  </section>;
}

export function Leaderboard({ account, onAccount, onCreate }: {
  account: Account | null; onAccount: () => void; onCreate: () => void;
}) {
  const [data, setData] = useState<Board | null>(null);
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const original = document.title;
    document.title = 'Leaderboard · Memeify';
    return () => { document.title = original; };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    let busy = false;
    let failures = 0;
    async function sync() {
      clearTimeout(timer);
      if (busy || document.hidden || controller.signal.aborted) return;
      busy = true;
      let again = true;
      try {
        const result = await request<Board | { preview: true }>('/api/leaderboard', {
          cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(9000)]),
        });
        if (controller.signal.aborted) return;
        if ('preview' in result) { setPreview(true); again = false; }
        else { setData(result); setPreview(false); }
        setError(false);
        failures = 0;
      } catch {
        if (!controller.signal.aborted) { setError(true); failures++; }
      } finally {
        busy = false;
        if (again && !controller.signal.aborted && !document.hidden)
          timer = window.setTimeout(sync, Math.min(60000, 10000 * (1 + failures)));
      }
    }
    void sync();
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('online', sync);
    return () => {
      controller.abort(); clearTimeout(timer);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('online', sync);
    };
  }, [retry]);
  const entries = data?.entries ?? [];
  const loading = !data && !preview && !error;
  return <main id="feed" className="leaderboard">
    <header className="lb-header" data-enter>
      <h1>Leaderboard<span aria-hidden="true">.</span></h1>
      <p>This week’s top 20 meme creators, ranked by Moxies and saves.</p>
    </header>
    <div className="lb-layout"><div className="lb-main">
      <section className="lb-standings" aria-labelledby="lb-heading">
        <div className="lb-heading"><div>
          <h2 id="lb-heading">Weekly standings</h2>
          <small>{data ? range(data) + ' · IST' : 'Monday to Sunday · IST'}</small>
        </div>
        {data && !error && <span className="lb-live" title="Refreshes every 10 seconds">Live</span>}
        </div>
        {error && <div className="lb-message" role="status">
          {data ? 'Updates paused. Showing the last standings.' : 'Standings are temporarily unavailable.'}
          <button className="text-button" onClick={() => setRetry(r => r + 1)}>Try again</button>
        </div>}
        {loading && <LoadingSkeleton label="Loading standings…" className="skeleton-standings">
          {[0, 1, 2, 3].map(row => <div key={row}>
            {[0, 1, 2, 3, 4].map(cell => <span className="skeleton skeleton-line" key={cell} />)}
          </div>)}
        </LoadingSkeleton>}
        {entries.length > 0 ? <table className="lb-table">
          <thead><tr><th scope="col">Rank</th><th scope="col">Creator</th><th scope="col">Moxies</th><th scope="col">Saves</th><th scope="col">Points</th></tr></thead>
          <tbody>{entries.map(entry => <tr key={entry.id} className={entry.rank === 1 ? 'lb-first' : undefined}>
            <td>{String(entry.rank).padStart(2,'0')}</td>
            <th scope="row"><a href={profilePath(entry.id)}>@{entry.handle}</a>{entry.id === account?.id && <small> You</small>}</th>
            <td>{entry.moxies}</td><td>{entry.saves}</td><td><strong>{entry.points}</strong></td>
          </tr>)}</tbody>
        </table> : !loading && !error && <div className="lb-empty">
          <Medal size={34} strokeWidth={1.4} aria-hidden="true" />
          <h3>{preview ? 'Standings are in the community workspace' : 'First place is open'}</h3>
          <p>{preview ? 'This guest preview has no creator accounts. The live board runs with the PostgreSQL community API.' :
            'The first eligible creator to earn a point this week will appear here.'}</p>
        </div>}
        {data && <footer className="lb-updated">Updated {time.format(new Date(data.updatedAt))} IST</footer>}
      </section>
      {data && account && <section className="lb-personal">
        <div><h3>Your standing</h3><p>{!account.verified ? 'Verify your email to participate.' : data.mine ?
          `#${data.mine.rank} this week · ${data.mine.moxies} Moxies · ${data.mine.saves} saves` :
          data.unlocked ? 'You’re eligible. Your next new Moxie or save earns points.' : 'Get 10 Moxies on one meme to enter.'}</p></div>
        {account.verified ? <strong>{data.mine?.points ?? 0}<small> pts</small></strong> :
          <button className="button" onClick={onAccount}>Verify email</button>}
      </section>}
      <details className="lb-rules" open><summary>How points work</summary>
        <p>Earn 10 Moxies from 10 other accounts on one public meme to unlock scoring. You start at zero.</p>
        <div className="lb-weights"><span><ThumbsUp size={16} aria-hidden="true" /> New Moxie <b>+1</b></span>
          <span><Bookmark size={16} aria-hidden="true" /> New save <b>+2</b></span></div>
        <p>After that, all your public memes can earn points. Undoing an action removes its points from open contests. Tied creators share a rank.</p>
        {data && <button type="button" className="text-button" onClick={onCreate}>Post a meme <ArrowUpRight size={15} aria-hidden="true" /></button>}
      </details>
    </div>
    <aside className="lb-history" aria-label="Previous winners">
      <h2>Winner archive</h2>
      <Winner label="Last week" period={data?.winners.week} />
      <Winner label="Last month" period={data?.winners.month} />
    </aside></div>
  </main>;
}
