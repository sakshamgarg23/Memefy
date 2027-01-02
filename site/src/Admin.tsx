import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Activity, ArrowRight, ArrowUpRight, Bot, Check, CircleAlert, CircleHelp, Clock3, Eye, Image, LayoutDashboard, Layers, LockKeyhole, LogOut, Plus, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import { ApiError, type Community, type Post, postPath, request, send } from './community';
import { Composer } from './Composer';
import { BrandLogo } from './BrandLogo';
import { CommunityIcon } from './CommunityIcon';
import { ThemeToggle } from './ThemeToggle';
import { AdminModeration } from './AdminModeration';
import { AdminCommunities } from './AdminCommunities';
import './admin.css';

interface TrafficCounts { visitor: number; suspected: number; unconfirmed: number }
interface MediaJob {
  post: string; title: string; kind: string; status: string; storage: string; attempts: number; availableAt: number;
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
  content?: { published: number; hidden: number; reported: number };
  media?: { queued: number; processing: number; failed: number; ready: number; jobs: MediaJob[] };
}
const navigation = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'moderation', label: 'Moderation', icon: ShieldCheck },
  { id: 'communities', label: 'Communities', icon: Users },
  { id: 'media', label: 'Media', icon: Image },
  { id: 'traffic', label: 'Traffic', icon: Activity },
] as const;
type Section = typeof navigation[number]['id'];
const descriptions: Record<Section, string> = {
  overview: 'Your community at a glance.',
  moderation: 'Review reports and manage post visibility.',
  communities: 'Update community pictures and manage moderators, appeals and activity.',
  media: 'Keep uploads moving and recover failed jobs.',
  traffic: 'Understand visits and browser check-ins.',
};
const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });
const initialSection = (): Section => navigation.find(item => location.hash === '#' + item.id)?.id ?? 'overview';

export function Admin() {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [phase, setPhase] = useState<'checking' | 'login' | 'dashboard' | 'offline'>('checking');
  const [section, setSection] = useState<Section>(initialSection);
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [pending, setPending] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [publishing, setPublishing] = useState<{ community?: string } | null>(null);
  const [published, setPublished] = useState<Post | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [mediaAction, setMediaAction] = useState<string | null>(null);
  const [mediaMessage, setMediaMessage] = useState<{ text: string; failed?: boolean } | null>(null);
  const controller = useRef<AbortController | null>(null);
  const selectedLink = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const query = matchMedia('(max-width: 800px)');
    const reveal = () => {
      if (query.matches) selectedLink.current?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' });
    };
    reveal();
    query.addEventListener('change', reveal);
    return () => query.removeEventListener('change', reveal);
  }, [section, phase]);

  useEffect(() => {
    const current = new AbortController();
    controller.current = current;
    let active = Boolean(stats);
    let fetching = false;
    async function load() {
      if (fetching || current.signal.aborted) return;
      fetching = true;
      setRefreshing(true);
      try {
        const data = await request<AdminStats>('/api/admin/stats', { signal: current.signal });
        if (current.signal.aborted) return;
        active = true;
        setStats(data);
        if (data.registeredUsers == null) setSection(current => current === 'traffic' ? current : 'overview');
        setPhase('dashboard');
        setError('');
      } catch (reason) {
        if (current.signal.aborted) return;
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
        if (!current.signal.aborted) setRefreshing(false);
      }
    }
    void load();
    const tick = () => { if (active && !document.hidden) void load(); };
    const timer = window.setInterval(tick, 10_000);
    document.addEventListener('visibilitychange', tick);
    return () => { current.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [refresh]);

  function navigate(next: Section) {
    setSection(next);
    history.replaceState(history.state, '', location.pathname + location.search + '#' + next);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setError('');
    setPending(true);
    try {
      await send('/api/admin/login', 'POST', { password });
      setPassword('');
      setPhase('checking');
      setRefresh(value => value + 1);
    } catch (reason) { setError((reason as Error).message); }
    finally { setPending(false); }
  }
  async function signOut() {
    setPending(true);
    controller.current?.abort();
    try {
      await send('/api/admin/logout', 'POST', {});
      setStats(null);
      setPublishing(null);
      setPublished(null);
      setMediaMessage(null);
      setError('');
      setPhase('login');
    } catch (reason) { setError((reason as Error).message); }
    finally { setPending(false); setRefresh(value => value + 1); }
  }
  async function processMedia(id?: string) {
    if (mediaAction) return;
    setMediaAction(id ?? 'backfill');
    setMediaMessage(null);
    try {
      if (id) {
        await send('/api/admin/media/' + encodeURIComponent(id) + '/retry', 'POST', {});
        setMediaMessage({ text: 'Job queued for another attempt.' });
      } else {
        const { queued } = await send<{ queued: number }>('/api/admin/videos/backfill', 'POST', {});
        setMediaMessage({ text: queued ? `${queued} media jobs queued.` : 'Media checked. Any waiting jobs have resumed.' });
      }
      setRefresh(value => value + 1);
    } catch (reason) { setMediaMessage({ text: (reason as Error).message, failed: true }); }
    finally { setMediaAction(null); }
  }
  const selected = navigation.find(item => item.id === section)!;
  const failed = stats?.media?.failed ?? 0;
  const reported = stats?.content?.reported ?? 0;

  return <div className="admin-app">
    <header className="site-header">
      <div className="admin-wrap admin-header">
        <a className="brand admin-brand" href="/" aria-label="Moxio home"><BrandLogo /></a>
        <span className="admin-header-label">Admin</span>
        <div className="admin-header-actions">
          <ThemeToggle />
          <a className="button admin-view-feed" href="/" target="_blank" rel="noopener noreferrer">View feed <ArrowUpRight size={16} aria-hidden="true" /></a>
          {phase === 'dashboard' && <button className="icon-button" type="button" aria-label="Sign out of admin" title="Sign out"
            disabled={pending} onClick={() => void signOut()}><LogOut size={18} aria-hidden="true" /></button>}
        </div>
      </div>
    </header>
    <main id="feed" className={'admin-wrap admin-main' + (phase === 'dashboard' ? ' admin-layout' : '')}>
      {phase === 'checking' && <div className="admin-loading" role="status"><RefreshCw size={20} aria-hidden="true" /> Opening admin…</div>}
      {phase === 'offline' && <section className="admin-login"><CircleAlert size={28} aria-hidden="true" />
        <h1>Couldn’t load admin</h1><p role="alert">{error}</p>
        <button className="button" type="button" onClick={() => setRefresh(value => value + 1)}>Try again</button>
      </section>}
      {phase === 'login' && <section className="admin-login" aria-labelledby="login-title">
        <div className="admin-lock"><LockKeyhole size={24} aria-hidden="true" /></div>
        <h1 id="login-title">Welcome back.</h1><p>Sign in to manage Moxio.</p>
        <form onSubmit={signIn}>
          <label htmlFor="admin-password">Admin password</label>
          <div className="admin-password">
            <input id="admin-password" type={showPassword ? 'text' : 'password'} autoComplete="current-password"
              required maxLength={256} disabled={pending} value={password} onChange={event => setPassword(event.target.value)} />
            <button className="icon-button" type="button" aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword} onClick={() => setShowPassword(value => !value)}><Eye size={18} aria-hidden="true" /></button>
          </div>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="button button-accent" type="submit" disabled={pending}>{pending ? 'Signing in…' : 'Open dashboard'}<ArrowRight size={17} aria-hidden="true" /></button>
        </form>
      </section>}
      {phase === 'dashboard' && stats && <>
        <aside className="admin-sidebar">
          <p className="admin-nav-label">Workspace</p>
          <nav aria-label="Admin sections">{navigation.filter(item => stats.registeredUsers != null || item.id === 'overview' || item.id === 'traffic').map(({ id, label, icon: Icon }) => {
            const count = id === 'moderation' ? reported : id === 'media' ? failed : 0;
            return <button ref={section === id ? selectedLink : undefined} key={id} type="button" aria-current={section === id ? 'page' : undefined} onClick={() => navigate(id)}>
              <Icon size={19} aria-hidden="true" />{label}{count > 0 && <span className="admin-nav-count">{count}</span>}
            </button>;
          })}</nav>
          <div className="admin-sidebar-note"><ShieldCheck size={17} aria-hidden="true" /><span>Administrator access</span></div>
        </aside>
        <div className="admin-workspace">
          <header className="admin-intro">
            <div><h1>{selected.label}</h1><p>{descriptions[section]}</p></div>
            <button type="button" className="button button-accent" onClick={() => setPublishing({})}><Plus size={18} aria-hidden="true" /> Publish a meme</button>
          </header>
          <div className="admin-refresh"><span className={'admin-live-dot' + (error ? ' is-stale' : '')} aria-hidden="true" />
            <span>{error ? 'Update interrupted' : 'Live updates'} <span className="admin-update-time">· {time.format(stats.asOf)}</span></span>
            <button type="button" className="icon-button" aria-label="Refresh dashboard" disabled={refreshing} onClick={() => setRefresh(value => value + 1)}>
              <RefreshCw size={15} aria-hidden="true" /></button>
          </div>
          {error && <p className="admin-notice form-error" role="alert">{error}</p>}
          {published && <p className="admin-notice" role="status"><Check size={17} aria-hidden="true" />Published. <a href={postPath(published.id)}>View {published.title}</a></p>}
          {section === 'overview' && <>
            <div className="traffic-metrics">
              {stats.registeredUsers != null && <Metric title="Registered users" value={stats.registeredUsers} caption="All-time accounts" icon={<Users size={19} />} lead />}
              {stats.content && <Metric title="Public posts" value={stats.content.published} caption={`${stats.content.hidden} hidden`} icon={<Layers size={19} />} />}
              <Metric title="Online visitors" value={stats.online.visitor} caption="Active in the last 2 minutes" icon={<Activity size={19} />} />
              <Metric title="Communities" value={stats.communities.length} caption="Across Moxio" icon={<Users size={19} />} />
            </div>
            <div className="admin-panels">
              {stats.content && <section className="admin-panel admin-attention">
                <div className="admin-panel-heading"><h2>Needs attention</h2><span className="admin-small-count">{reported + failed}</span></div>
                <button className="admin-task" type="button" onClick={() => navigate('moderation')}>
                  <span className="admin-task-icon"><ShieldCheck size={20} aria-hidden="true" /></span>
                  <span><strong>Reported posts</strong><small>{reported ? 'Ready for review' : 'No open post reports'}</small></span>
                  <b>{reported}</b><ArrowRight size={17} aria-hidden="true" />
                </button>
                <button className="admin-task" type="button" onClick={() => navigate('media')}>
                  <span className="admin-task-icon"><Image size={20} aria-hidden="true" /></span>
                  <span><strong>Failed media jobs</strong><small>{failed ? 'Check uploads that need another attempt' : 'No failed uploads'}</small></span>
                  <b>{failed}</b><ArrowRight size={17} aria-hidden="true" />
                </button>
                {!reported && !failed && <p className="admin-all-clear"><Check size={16} aria-hidden="true" /> These queues are clear.</p>}
              </section>}
              <section className="admin-panel">
                <div className="admin-panel-heading"><h2>Publish to a community</h2><Plus size={18} aria-hidden="true" /></div>
                <div className="publish-communities">{stats.communities.map(community =>
                  <button className="publish-community" type="button" key={community.id} onClick={() => setPublishing({ community: community.id })}>
                    <CommunityIcon {...community} /><span>{community.name}</span><ArrowUpRight size={16} aria-hidden="true" />
                  </button>)}</div>
              </section>
            </div>
          </>}
          {section === 'moderation' && <AdminModeration refreshToken={refresh} refreshedAt={stats.asOf} />}
          {section === 'communities' && <AdminCommunities refreshToken={refresh} />}
          {section === 'media' && <>
            <div className="traffic-metrics">
              <Metric title="Queued" value={stats.media?.queued ?? 0} caption="Waiting to process" icon={<Clock3 size={19} />} />
              <Metric title="Processing" value={stats.media?.processing ?? 0} caption="Work in progress" icon={<RefreshCw size={19} />} />
              <Metric title="Failed" value={failed} caption="Available to review" icon={<CircleAlert size={19} />} />
              <Metric title="Ready" value={stats.media?.ready ?? 0} caption="Processing completed" icon={<Check size={19} />} />
            </div>
            <section className="admin-panel admin-media-panel">
              <div className="admin-panel-heading"><div><h2>Media queue</h2><p>Recent unfinished jobs. Originals stay available during optimization.</p></div>
                {stats.cloudVideoUploads && <button className="button" type="button" disabled={Boolean(mediaAction)} onClick={() => void processMedia()}>
                  <RefreshCw size={16} aria-hidden="true" />{mediaAction === 'backfill' ? 'Checking…' : 'Optimize existing media'}</button>}
              </div>
              {mediaMessage && <p className={mediaMessage.failed ? 'form-error' : 'moderation-status'} role={mediaMessage.failed ? 'alert' : 'status'}>{mediaMessage.text}</p>}
              {!stats.media?.jobs.length ? <div className="admin-empty"><Check size={25} aria-hidden="true" /><h3>Queue is clear</h3><p>New uploads will appear here while they process.</p></div>
                : <ul className="admin-job-list">{stats.media.jobs.map(job => <li key={job.post}>
                  <span className="admin-job-icon"><Image size={20} aria-hidden="true" /></span>
                  <div><strong>{job.title}</strong><small>{job.kind} · {job.attempts} {job.attempts === 1 ? 'attempt' : 'attempts'} · {job.storage.toUpperCase()}</small></div>
                  <span className={'admin-status admin-status-' + job.status}>{job.status}</span>
                  {job.status === 'failed' && job.storage === 'r2' && stats.cloudVideoUploads
                    ? <button className="button" type="button" disabled={Boolean(mediaAction)} onClick={() => void processMedia(job.post)}>{mediaAction === job.post ? 'Queuing…' : 'Retry job'}</button> : null}
                </li>)}</ul>}
            </section>
          </>}
          {section === 'traffic' && <>
            <div className="traffic-metrics">
              <Metric title="All visits online" value={sum(stats.online)} caption={`${sum(stats.lastDay).toLocaleString()} browsers in the last 24h`} icon={<Activity size={19} />} lead />
              <Metric title="Likely visitors" value={stats.online.visitor} caption={`${stats.lastDay.visitor.toLocaleString()} in the last 24h`} icon={<Users size={19} />} />
              <Metric title="Suspected bots" value={stats.online.suspected} caption={`${stats.lastDay.suspected.toLocaleString()} in the last 24h`} icon={<Bot size={19} />} />
              <Metric title="Unconfirmed" value={stats.online.unconfirmed} caption={`${stats.lastDay.unconfirmed.toLocaleString()} in the last 24h`} icon={<CircleHelp size={19} />} />
            </div>
            <section className="admin-panel"><h2>Bot signals</h2><p>Estimates use browser check-ins, crawler signatures and automation signals.</p>
              {stats.signals.length ? <div className="admin-table-scroll"><table className="signals-table">
                <thead><tr><th scope="col">Signal</th><th scope="col">Online</th><th scope="col">Last 24h</th></tr></thead>
                <tbody>{stats.signals.map(signal => <tr key={signal.reason}><th scope="row">{signal.reason}</th><td>{signal.online}</td><td>{signal.total}</td></tr>)}</tbody>
              </table></div> : <div className="admin-empty"><Check size={24} aria-hidden="true" /><p>No bot signals in the last 24 hours.</p></div>}
              <p className="signal-note">Unconfirmed visits loaded a page without a browser check-in.</p>
            </section>
          </>}
        </div>
      </>}
    </main>
    {publishing && stats && <Composer asAdmin platform={stats.processesUploads !== undefined} communities={stats.communities}
      defaultCommunity={publishing.community} onClose={() => setPublishing(null)}
      onPublished={post => { setPublished(post); setPublishing(null); setRefresh(value => value + 1); }} />}
  </div>;
}
function sum(counts: TrafficCounts) { return counts.visitor + counts.suspected + counts.unconfirmed; }
function Metric({ title, value, caption, icon, lead = false }: { title: string; value: number; caption: string; icon: ReactNode; lead?: boolean }) {
  return <section className={'traffic-metric' + (lead ? ' traffic-lead' : '')}>
    <h2>{title}<span aria-hidden="true">{icon}</span></h2><p>{value.toLocaleString()}</p><small>{caption}</small>
  </section>;
}
