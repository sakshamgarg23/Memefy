import { useEffect, useState, type FormEvent } from 'react';
import { type Community, communityPath, postPath, request, send } from './community';
import './communities.css';

interface AdminCommunity extends Community {
  moderators: string[];
  sharedVisitors: number;
  returnedVisitors: number;
  contributors: number;
}
interface Overview {
  communities: AdminCommunity[];
  appeals: { post: string; title: string; community: string; reason: string; body: string }[];
  comments: { id: string; post: string; title: string; community: string; body: string; scope: string | null; reports: string[] }[];
}

export function AdminCommunities({ onCreated }: { onCreated: () => void }) {
  const [data, setData] = useState<Overview | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    request<Overview>('/api/admin/communities', { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setData(result); })
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [revision]);

  async function update(path: string, method: 'POST' | 'PUT', body: object, message: string) {
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await send(path, method, body);
      setStatus(message);
      setRevision(value => value + 1);
      if (method === 'POST') onCreated();
      return true;
    } catch (failure) { setError((failure as Error).message); return false; }
    finally { setBusy(false); }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (await update('/api/admin/communities', 'POST', Object.fromEntries(new FormData(form)), 'Community created.')) form.reset();
  }

  async function assign(event: FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault();
    const form = event.currentTarget;
    const handle = new FormData(form).get('handle');
    if (await update('/api/admin/communities/' + id + '/moderators', 'PUT', { handle, enabled: true }, 'Moderator granted access.')) form.reset();
  }

  return <section className="admin-panel admin-community-panel">
    <h2>Communities</h2>
    <details>
      <summary>Create a community</summary>
      <form className="community-form" onSubmit={event => void create(event)}>
        <label>Name<input name="name" maxLength={80} required /></label>
        <label>Address<input name="id" maxLength={48} pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="placement-memes" required /></label>
        <label>Description<textarea name="description" rows={2} maxLength={400} required /></label>
        <label>Rules<textarea name="rules" rows={3} maxLength={2000} /></label>
        <button type="submit" className="button button-accent" disabled={busy}>Create</button>
      </form>
    </details>
    {error && <p className="form-error" role="alert">{error} {!data &&
      <button className="button" type="button" onClick={() => { setError(''); setRevision(value => value + 1); }}>Retry</button>}</p>}
    {status && <p role="status">{status}</p>}
    {!data && !error && <p role="status">Loading communities…</p>}
    {data && <p className="muted">Activity over the last seven days. Return visits count browsers that opened a shared post and visited again on a later day.</p>}
    {data?.communities.map(community => <details className="community-queue-item" key={community.id}>
      <summary>{community.name}</summary>
      <p><a href={communityPath(community.id)}>Open community</a></p>
      <p>{community.sharedVisitors} visitors from shares · {community.returnedVisitors} returned · {community.contributors} members posted or replied</p>
      <form className="community-form" onSubmit={event => void assign(event, community.id)}>
        <label>Moderator username<input name="handle" maxLength={28} required /></label>
        <button className="button" type="submit" disabled={busy}>Grant moderator access</button>
      </form>
      {community.moderators.map(handle => <div className="community-action-row" key={handle}>
        <span>@{handle}</span>
        <button className="button" type="button" disabled={busy} onClick={() => void update(
          '/api/admin/communities/' + community.id + '/moderators', 'PUT', { handle, enabled: false }, 'Moderator access revoked.')}>Revoke access</button>
      </div>)}
    </details>)}
    <h3>Community appeals</h3>
    {data?.appeals.length === 0 && <p className="muted">No pending appeals.</p>}
    {data?.appeals.map(appeal => <article className="community-queue-item" key={appeal.post}>
      <h4>{appeal.title} · {appeal.community}</h4>
      <p>Removal reason · {appeal.reason}</p>
      <p>{appeal.body}</p>
      <div className="community-actions">
        <button className="button" type="button" disabled={busy} onClick={() => void update(
          '/api/admin/community-appeals/' + appeal.post, 'PUT', { decision: 'uphold' }, 'Removal upheld.')}>Uphold removal</button>
        <button className="button" type="button" disabled={busy} onClick={() => void update(
          '/api/admin/community-appeals/' + appeal.post, 'PUT', { decision: 'restore' }, 'Post restored.')}>Restore post</button>
      </div>
    </article>)}
    {data && <details><summary>Community comment moderation</summary>
      {data.comments.length === 0 && <p className="muted">No reported or removed comments.</p>}
      {data.comments.map(comment => <article className="community-queue-item" key={comment.id}>
        <h4><a href={postPath(comment.post) + '#comment-' + comment.id}>{comment.title}</a> · {comment.community}</h4>
        <p>{comment.body || 'GIF reply'}</p>
        {comment.reports.length > 0 && <p>{comment.reports.join(' · ')}</p>}
        <div className="community-actions">
          {comment.scope && <button className="button" type="button" disabled={busy} onClick={() => void update(
            '/api/admin/community-comments/' + comment.id, 'PUT', { action: 'restore' }, 'Comment restored.')}>Restore comment</button>}
          {comment.scope !== 'site' && <button className="button" type="button" disabled={busy} onClick={() => void update(
            '/api/admin/community-comments/' + comment.id, 'PUT', { action: 'hide' }, 'Site removal applied.')}>Remove at site level</button>}
          {!comment.scope && <button className="button" type="button" disabled={busy} onClick={() => void update(
            '/api/admin/community-comments/' + comment.id, 'PUT', { action: 'dismiss' }, 'Reports dismissed.')}>Dismiss reports</button>}
        </div>
      </article>)}
    </details>}
  </section>;
}
