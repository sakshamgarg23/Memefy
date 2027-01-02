import { useEffect, useState, type FormEvent } from 'react';
import { postPath, request, send } from './community';
import { Check, Image, Search, ShieldCheck } from 'lucide-react';
import { timeAgo } from './community';

const views = [
  ['reported', 'Reported'],
  ['trending', 'Trending'],
  ['all', 'All posts'],
  ['hidden', 'Hidden'],
] as const;
type View = typeof views[number][0];
type Action = 'hide' | 'restore' | 'exclude-trending' | 'allow-trending';

interface ModerationPost {
  id: string;
  title: string;
  community: string;
  score: number;
  commentCount: number;
  hidden: boolean;
  excludedFromTrending: boolean;
  reportCount: number;
  reasons: string[];
  kind?: string;
  preview?: string | null;
  createdAt?: number;
}

interface Page {
  posts: ModerationPost[];
  previousOffset: number | null;
  nextOffset: number | null;
}

const emptyMessages: Record<View, string> = {
  reported: 'No reports on public posts.',
  trending: 'No posts are currently trending.',
  all: 'No published posts yet.',
  hidden: 'No hidden posts.',
};
const messages: Record<Action, string> = {
  hide: 'Post hidden from the feed and public links.',
  restore: 'Post restored to the public feed.',
  'exclude-trending': 'Post removed from Trending. Its public link still works.',
  'allow-trending': 'Post is eligible for Trending again.',
};

export function AdminModeration({ refreshToken, refreshedAt }: { refreshToken: number; refreshedAt: number }) {
  const [view, setView] = useState<View>('reported');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<Page | null>(null);
  const [reload, setReload] = useState(0);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [status, setStatus] = useState('');
  const reportRefresh = view === 'reported' ? refreshedAt : 0;

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ view, q: search, offset: String(offset) });
    setLoadError('');
    request<Page>('/api/admin/posts?' + params, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setPage(data); })
      .catch((error: Error) => { if (!controller.signal.aborted) setLoadError(error.message); });
    return () => controller.abort();
  }, [view, search, offset, refreshToken, reportRefresh, reload]);

  function changeOffset(value: number) {
    if (offset !== value) setPage(null);
    setOffset(value);
    setConfirming(null);
    setActionError('');
  }

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = query.trim();
    if (search !== next) setPage(null);
    setSearch(next);
    changeOffset(0);
  }

  async function update(id: string, action: Action) {
    if (pending) return;
    setPending(true);
    setStatus('');
    setActionError('');
    try {
      await send(`/api/admin/posts/${encodeURIComponent(id)}/moderation`, 'PUT', { action });
      setPage(null);
      setConfirming(null);
      setStatus(messages[action]);
      setReload(previous => previous + 1);
    } catch (error) {
      setActionError((error as Error).message);
    } finally {
      setPending(false);
    }
  }

  return <section className="admin-panel moderation-panel" aria-labelledby="moderation-title">
    <div className="admin-panel-heading"><div><h2 id="moderation-title">Post review</h2>
      <p>Inspect a post before changing its visibility.</p></div><ShieldCheck size={21} aria-hidden="true" /></div>
    <div className="moderation-filters" role="group" aria-label="Post filters">
      {views.map(([id, label]) => <button key={id} className="button" type="button" aria-pressed={view === id} disabled={pending}
        onClick={() => { if (view !== id) setPage(null); setView(id); changeOffset(0); }}>{label}</button>)}
    </div>
    <form className="moderation-search" role="search" aria-label="Find a post to moderate" onSubmit={submitSearch}>
      <input type="search" aria-label="Post title or ID" placeholder="Search by post title or ID" maxLength={120} disabled={pending}
        value={query} onChange={(event) => setQuery(event.target.value)} />
      <button className="button" type="submit" disabled={pending}><Search size={16} aria-hidden="true" />Search</button>
    </form>
    {status && <p className="moderation-status" role="status">{status}</p>}
    {actionError && <p className="form-error" role="alert">{actionError}</p>}
    {loadError && <div><p className="form-error" role="alert">{loadError}</p>
      <button className="button" type="button" onClick={() => setReload(previous => previous + 1)}>Retry</button></div>}
    {!page && !loadError && <p role="status">Loading posts…</p>}
    {page && page.posts.length === 0 && <div className="admin-empty"><Check size={26} aria-hidden="true" />
      <h3>{search ? 'No matching posts' : view === 'reported' ? 'You’re caught up' : 'Nothing here yet'}</h3>
      <p>{search ? 'Try another title or post ID.' : emptyMessages[view]}</p></div>}
    {page && page.posts.length > 0 && <ul className="moderation-list">
      {page.posts.map(post => <li className="moderation-post" key={post.id}>
        <div className="moderation-preview" aria-hidden="true">
          {post.preview && !post.hidden ? <img src={post.preview} width={88} height={100} loading="lazy" decoding="async" alt="" />
            : <Image size={24} />}
        </div>
        <div className="moderation-body">
        <div className="moderation-post-title">
          {post.hidden ? <strong>{post.title}</strong>
            : <a href={postPath(post.id)} target="_blank" rel="noopener noreferrer">{post.title}</a>}
          <span className={'admin-status' + (post.hidden ? ' admin-status-failed' : '')}>{post.hidden ? 'Hidden' : post.excludedFromTrending ? 'Off Trending' : 'Public'}</span>
        </div>
        <p>{post.community}{post.createdAt ? ' · ' + timeAgo(post.createdAt) : ''} · {post.score} Moxies · {post.commentCount} comments
          {post.reportCount > 0 && <strong className="moderation-report-count"> · {post.reportCount} {post.reportCount === 1 ? 'report' : 'reports'}</strong>}</p>
        {post.reasons.length > 0 && <ul className="moderation-reasons" aria-label="Recent report reasons">
          {post.reasons.map((reason, index) => <li key={index}>{reason}</li>)}
        </ul>}
        {confirming === post.id ? <div className="moderation-confirm" role="group" aria-label="Confirm post visibility change">
          <p>Hide this post from the feed, profiles, and anyone opening its link?</p>
          <div className="moderation-actions">
            <button className="button" type="button" autoFocus disabled={pending} onClick={() => setConfirming(null)}>Cancel</button>
            <button className="button admin-danger" type="button" disabled={pending} onClick={() => void update(post.id, 'hide')}>Confirm hide</button>
          </div>
        </div> : <div className="moderation-actions">
          {post.hidden
            ? <button className="button" type="button" disabled={pending} onClick={() => void update(post.id, 'restore')}>Restore post</button>
            : <>
              <button className="button" type="button" disabled={pending}
                onClick={() => void update(post.id, post.excludedFromTrending ? 'allow-trending' : 'exclude-trending')}>
                {post.excludedFromTrending ? 'Allow in Trending' : 'Remove from Trending'}
              </button>
              <button className="button" type="button" disabled={pending} onClick={() => setConfirming(post.id)}>Hide post</button>
            </>}
        </div>}
        </div>
      </li>)}
    </ul>}
    {page && (page.previousOffset != null || page.nextOffset != null) && <div className="moderation-actions moderation-pages">
      <button className="button" type="button" disabled={pending || page.previousOffset == null}
        onClick={() => changeOffset(page.previousOffset ?? 0)}>Previous page</button>
      <button className="button" type="button" disabled={pending || page.nextOffset == null}
        onClick={() => changeOffset(page.nextOffset ?? offset)}>Next page</button>
    </div>}
  </section>;
}
