import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Activity, ArrowUpRight, Bot, CircleHelp, LockKeyhole, LogOut, Plus, RefreshCw, Users } from 'lucide-react';
import { ApiError, type Community, type Post, postPath, request, send } from './community';
import { Composer } from './Composer';
import { BrandLogo } from './BrandLogo';
import { CommunityIcon } from './Post';
import { ThemeToggle } from './ThemeToggle';
import { AdminModeration } from './AdminModeration';
import { AdminCommunities } from './AdminCommunities';
import './admin.css';

interface TrafficCounts {
  visitor: number;
  suspected: number;
  unconfirmed: number;
}

interface AdminStats {
  asOf: number;
  registeredUsers?: number;
  online: TrafficCounts;
  lastDay: TrafficCounts;
  signals: { reason: string; total: number; online: number }[];
  communities: Community[];
  processesUploads?: boolean;
  cloudVideoUploads?: boolean;
}
const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });

export function Admin() {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [phase, setPhase] = useState<'checking' | 'login' | 'dashboard' | 'offline'>('checking');
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [publishing, setPublishing] = useState<{ community?: string } | null>(null);
  const [published, setPublished] = useState<Post | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [backfill, setBackfill] = useState<{ busy: boolean; message: string; failed?: boolean }>({ busy: false, message: '' });

  useEffect(() => {
    const controller = new AbortController();
    let active = false;
    let fetching = false;
    async function load() {
      if (fetching || controller.signal.aborted) return;
      fetching = true;
      try {
        const data = await request<AdminStats>('/api/admin/stats', { signal: controller.signal });
        if (controller.signal.aborted) return;
        active = true;
        setStats(data);
        setPhase('dashboard');
        setError('');
      } catch (reason) {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) {
          active = false;
          setStats(null);
          setPublishing(null);
          setPublished(null);
          setPhase('login');
        } else {
          setError((reason as Error).message);
          if (!active) setPhase('offline');
        }
      } finally {
        fetching = false;
      }
    }
    void load();
    const timer = window.setInterval(() => {
      if (active && document.visibilityState === 'visible') void load();
    }, 10_000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [refresh]);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setPending(true);
    try {
      await send('/api/admin/login', 'POST', { password });
      setPassword('');
      setPhase('checking');
      setRefresh((previous) => previous + 1);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setPending(false);
    }
  }

  async function signOut() {
    setPending(true);
    try {
      await send('/api/admin/logout', 'POST', {});
      setStats(null);
      setPublishing(null);
      setPublished(null);
      setError('');
      setPhase('login');
      setRefresh((previous) => previous + 1);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) setRefresh((previous) => previous + 1);
      else setError((reason as Error).message);
    } finally {
      setPending(false);
    }
  }

  async function prepareOlderVideos() {
    setBackfill({ busy: true, message: '' });
    try {
      const { queued } = await send<{ queued: number }>('/api/admin/videos/backfill', 'POST', {});
      setBackfill({ busy: false, message: queued ? `${queued} ${queued === 1 ? 'video' : 'videos'} queued.` : 'Checked for older videos and resumed any waiting jobs.' });
    } catch (reason) {
      setBackfill({ busy: false, message: (reason as Error).message, failed: true });
    }
  }

  return (
    <>
      <header className="site-header">
        <div className="admin-wrap admin-header">
          <a className="brand admin-brand" href="/" aria-label="Memeify home">
            <BrandLogo />
          </a>
          <div className="admin-header-actions">
            <ThemeToggle />
            <a className="button" href="/">View feed <ArrowUpRight size={16} aria-hidden="true" /></a>
            {phase === 'dashboard' && <button className="button" type="button" disabled={pending} onClick={() => void signOut()}><LogOut size={16} aria-hidden="true" /> Sign out</button>}
          </div>
        </div>
      </header>

      <main id="feed" className="admin-wrap admin-main">
        {phase === 'checking' && <p role="status">Opening dashboard…</p>}
        {phase === 'offline' && (
          <div className="admin-login">
            <h1>Admin dashboard</h1>
            <p role="alert">{error}</p>
            <button className="button" type="button" onClick={() => setRefresh((previous) => previous + 1)}>Retry</button>
          </div>
        )}
        {phase === 'login' && (
          <section className="admin-login" aria-labelledby="login-title">
            <div className="admin-lock"><LockKeyhole size={23} aria-hidden="true" /></div>
            <h1 id="login-title">Admin sign-in</h1>
            <form onSubmit={signIn}>
              <label>Admin password
                <input type="password" autoComplete="current-password" required maxLength={256} value={password}
                  onChange={(event) => setPassword(event.target.value)} />
              </label>
              {error && <p className="form-error" role="alert">{error}</p>}
              <button className="button button-accent" type="submit" disabled={pending}>{pending ? 'Signing in…' : 'Sign in'}</button>
            </form>
          </section>
        )}
        {phase === 'dashboard' && stats && (
          <>
            <header className="admin-intro">
              <div>
                <h1>Admin dashboard</h1>
                <p>Activity over the last two minutes. Counts update every 10 seconds.</p>
              </div>
              <button type="button" className="button button-accent" onClick={() => setPublishing({})}><Plus size={19} aria-hidden="true" /> Publish a meme</button>
            </header>
            <div className="admin-refresh">
              <span>Updated {time.format(stats.asOf)}</span>
              <button type="button" className="icon-button" aria-label="Refresh stats" onClick={() => setRefresh((previous) => previous + 1)}>
                <RefreshCw size={16} aria-hidden="true" />
              </button>
            </div>
            {error && <p className="form-error" role="alert">{error}</p>}
            <div className={`traffic-metrics${stats.registeredUsers != null ? ' has-accounts' : ''}`}>
              {stats.registeredUsers != null && <Metric title="Registered users" value={stats.registeredUsers} icon={<Users size={20} />} lead />}
              <Metric title="Online now" value={sum(stats.online)} total={sum(stats.lastDay)} icon={<Activity size={20} />} lead={stats.registeredUsers == null} />
              <Metric title="Likely visitors" value={stats.online.visitor} total={stats.lastDay.visitor} icon={<Users size={20} />} />
              <Metric title="Suspected bots" value={stats.online.suspected} total={stats.lastDay.suspected} icon={<Bot size={20} />} />
              <Metric title="Unconfirmed" value={stats.online.unconfirmed} total={stats.lastDay.unconfirmed} icon={<CircleHelp size={20} />} />
            </div>
            <div className="admin-panels">
              {stats.registeredUsers != null && <AdminModeration refreshToken={refresh} refreshedAt={stats.asOf} />}
              {stats.registeredUsers != null && <AdminCommunities onCreated={() => setRefresh(previous => previous + 1)} />}
              {stats.cloudVideoUploads && <section className="admin-panel" aria-labelledby="video-processing">
                <h2 id="video-processing">Video processing</h2>
                <button className="button" type="button" disabled={backfill.busy} onClick={prepareOlderVideos}>
                  {backfill.busy ? 'Checking videos…' : 'Optimize older videos'}
                </button>
                {backfill.message && <p role={backfill.failed ? 'alert' : 'status'} className={backfill.failed ? 'form-error' : undefined}>{backfill.message}</p>}
              </section>}
              <section className="admin-panel" aria-labelledby="bot-signals">
                <h2 id="bot-signals">Bot signals</h2>
                <p>Traffic estimates use browser check-ins, crawler signatures, and automation signals.</p>
                {stats.signals.length ? (
                  <table className="signals-table">
                    <thead><tr><th scope="col">Signal</th><th scope="col">Online</th><th scope="col">Last 24h</th></tr></thead>
                    <tbody>
                      {stats.signals.map((signal) => <tr key={signal.reason}><th scope="row">{signal.reason}</th><td>{signal.online}</td><td>{signal.total}</td></tr>)}
                    </tbody>
                  </table>
                ) : <p className="signal-empty">No bot signals in the last 24 hours.</p>}
                <p className="signal-note">Unconfirmed visits loaded a page without a browser check-in.</p>
              </section>
              <section className="admin-panel" aria-labelledby="publish-title">
                <h2 id="publish-title">Post to a community</h2>
                <p>Choose where to publish an image or video as Memeify.</p>
                <div className="publish-communities">
                  {stats.communities.map((community) => (
                    <button className="publish-community" type="button" key={community.id} onClick={() => setPublishing({ community: community.id })}>
                      <CommunityIcon id={community.id} name={community.name} />
                      {community.name}
                      <ArrowUpRight size={17} aria-hidden="true" />
                    </button>
                  ))}
                </div>
                {published && <p className="published" role="status">Published. <a href={postPath(published.id)}>View {published.title}</a></p>}
              </section>
            </div>
          </>
        )}
      </main>
      {publishing && stats && (
        <Composer
          asAdmin
          platform={stats.processesUploads}
          communities={stats.communities}
          defaultCommunity={publishing.community}
          onClose={() => setPublishing(null)}
          onPublished={(post) => { setPublished(post); setPublishing(null); }}
        />
      )}
    </>
  );
}

function sum(counts: TrafficCounts) {
  return counts.visitor + counts.suspected + counts.unconfirmed;
}

function Metric({ title, value, total, icon, lead = false }: {
  title: string;
  value: number;
  total?: number;
  icon: ReactNode;
  lead?: boolean;
}) {
  return (
    <section className={`traffic-metric ${lead ? 'traffic-lead' : ''}`}>
      <h2>{title}<span aria-hidden="true">{icon}</span></h2>
      <p>{value.toLocaleString()}</p>
      <small>{total == null ? 'All-time accounts' : `${total.toLocaleString()} in the last 24h`}</small>
    </section>
  );
}
