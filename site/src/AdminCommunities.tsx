import { useEffect, useState, type FormEvent } from 'react';
import { type Community, communityPath, postPath, request, send } from './community';
import { AvatarPicker, type AvatarDraft } from './CommunityAvatarPicker';
import { CommunityIcon } from './CommunityIcon';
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

function CommunityPictureForm({ community, busy, onSave }: {
  community: Community;
  busy: boolean;
  onSave: (community: Community, draft: AvatarDraft) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<AvatarDraft>();
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || busy) return;
    if (await onSave(community, draft)) setDraft(undefined);
  }
  return <form className="community-form admin-community-picture" aria-label={'Picture for ' + community.name}
    onSubmit={event => void save(event)}>
    <AvatarPicker community={community} draft={draft} onChange={setDraft} disabled={busy} />
    <div className="community-actions">
      <button className="button button-accent" type="submit" disabled={busy || !draft}>Save picture</button>
      {draft && <button className="button" type="button" disabled={busy} onClick={() => setDraft(undefined)}>Discard changes</button>}
    </div>
  </form>;
}

export function AdminCommunities({ refreshToken = 0 }: { refreshToken?: number }) {
  const [data, setData] = useState<Overview | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    request<Overview>('/api/admin/communities', { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setData(result); })
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [revision, refreshToken]);

  async function update(path: string, body: object, message: string) {
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await send(path, 'PUT', body);
      setStatus(message);
      setRevision(value => value + 1);
      return true;
    } catch (failure) { setError((failure as Error).message); return false; }
    finally { setBusy(false); }
  }

  async function assign(event: FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault();
    const form = event.currentTarget;
    const handle = new FormData(form).get('handle');
    if (await update('/api/admin/communities/' + id + '/moderators', { handle, enabled: true }, 'Moderator granted access.')) form.reset();
  }

  async function savePicture(community: Community, draft: AvatarDraft) {
    if (busy) return false;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      let body: FormData | { avatar: string | null };
      if ('photo' in draft) {
        body = new FormData();
        body.set('photo', draft.photo);
      } else body = draft;
      const { avatar } = await send<{ avatar: string | null }>(
        '/api/admin/communities/' + encodeURIComponent(community.id) + '/avatar', 'PUT', body);
      setData(current => current && ({ ...current, communities: current.communities.map(item =>
        item.id === community.id ? { ...item, avatar } : item) }));
      setStatus(community.name + ' picture saved.');
      return true;
    } catch (failure) { setError((failure as Error).message); return false; }
    finally { setBusy(false); }
  }

  return <section className="admin-panel admin-community-panel">
    <h2>Communities</h2>
    {error && <p className="form-error" role="alert">{error} {!data &&
      <button className="button" type="button" onClick={() => { setError(''); setRevision(value => value + 1); }}>Retry</button>}</p>}
    {status && <p role="status">{status}</p>}
    {!data && !error && <p role="status">Loading communities…</p>}
    {data && <p className="muted">Activity over the last seven days. Return visits count browsers that opened a shared post and visited again on a later day.</p>}
    {data?.communities.map(community => <details className="community-queue-item" key={community.id}>
      <summary><span className="admin-community-identity"><CommunityIcon {...community} />{community.name}</span></summary>
      <p><a href={communityPath(community.id)}>Open community</a></p>
      <CommunityPictureForm community={community} busy={busy} onSave={savePicture} />
      <p>{community.sharedVisitors} visitors from shares · {community.returnedVisitors} returned · {community.contributors} members posted or replied</p>
      <form className="community-form" onSubmit={event => void assign(event, community.id)}>
        <label>Moderator username<input name="handle" maxLength={28} required /></label>
        <button className="button" type="submit" disabled={busy}>Grant moderator access</button>
      </form>
      {community.moderators.map(handle => <div className="community-action-row" key={handle}>
        <span>@{handle}</span>
        <button className="button" type="button" disabled={busy} onClick={() => void update(
          '/api/admin/communities/' + community.id + '/moderators', { handle, enabled: false }, 'Moderator access revoked.')}>Revoke access</button>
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
          '/api/admin/community-appeals/' + appeal.post, { decision: 'uphold' }, 'Removal upheld.')}>Uphold removal</button>
        <button className="button" type="button" disabled={busy} onClick={() => void update(
          '/api/admin/community-appeals/' + appeal.post, { decision: 'restore' }, 'Post restored.')}>Restore post</button>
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
            '/api/admin/community-comments/' + comment.id, { action: 'restore' }, 'Comment restored.')}>Restore comment</button>}
          {comment.scope !== 'site' && <button className="button" type="button" disabled={busy} onClick={() => void update(
            '/api/admin/community-comments/' + comment.id, { action: 'hide' }, 'Site removal applied.')}>Remove at site level</button>}
          {!comment.scope && <button className="button" type="button" disabled={busy} onClick={() => void update(
            '/api/admin/community-comments/' + comment.id, { action: 'dismiss' }, 'Reports dismissed.')}>Dismiss reports</button>}
        </div>
      </article>)}
    </details>}
  </section>;
}
