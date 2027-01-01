import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ImagePlus, Pin, ShieldCheck } from 'lucide-react';
import { communityStickers } from '../shared/media-catalog.mjs';
import { type Community, postPath, request, send } from './community';
import { CommunityIcon } from './CommunityIcon';
import { Modal } from './Modal';
import './communities.css';

export type CommunityOrder = 'top' | 'new';
interface CommunityDetails extends Community {
  rules: string;
  members: number;
  joined: boolean;
  owner: boolean;
  moderator: boolean;
  restricted: boolean;
  pinned: { id: string; title: string } | null;
}

type AvatarDraft = { avatar: string | null } | { photo: File };

function communityForm(form: HTMLFormElement, draft?: AvatarDraft) {
  const data = new FormData(form);
  if (draft && 'photo' in draft) {
    data.set('photo', draft.photo);
    return data;
  }
  return { ...Object.fromEntries(data), avatar: draft?.avatar };
}

function AvatarPicker({ community, draft, onChange, disabled }: {
  community: Pick<Community, 'id' | 'name' | 'avatar'>;
  draft?: AvatarDraft;
  onChange: (value: AvatarDraft) => void;
  disabled: boolean;
}) {
  const [preview, setPreview] = useState<string>();
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const photo = draft && 'photo' in draft ? draft.photo : undefined;
  const avatar = draft ? ('avatar' in draft ? draft.avatar : null) : community.avatar;
  useEffect(() => {
    if (!photo) { setPreview(undefined); return; }
    const url = URL.createObjectURL(photo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  function select(avatar: string | null) {
    setError('');
    onChange({ avatar });
  }

  return <fieldset className="community-avatar-picker" disabled={disabled}>
    <legend>Community picture</legend>
    <div className="community-avatar-preview">
      <CommunityIcon {...community} avatar={avatar} preview={photo && preview} />
      <div className="community-avatar-controls">
        <button className="button" type="button" onClick={() => input.current?.click()}><ImagePlus size={17} aria-hidden="true" /> Upload image</button>
        <button className="text-button" type="button" aria-pressed={!photo && !avatar} onClick={() => select(null)}>Use initial</button>
        <p className="muted">JPG, PNG or WebP up to 2 MB</p>
      </div>
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" aria-label="Choose community image" hidden
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (!file) return;
          if (file.size > 2 * 1024 * 1024) { setError('Choose an image up to 2 MB.'); return; }
          setError('');
          onChange({ photo: file });
        }} />
    </div>
    <div className="community-sticker-options" role="group" aria-label="Choose a sticker">
      {communityStickers.map(({ id, label }) => <button className="community-sticker-option" type="button" key={id}
        aria-label={label} title={label} aria-pressed={avatar === 'sticker:' + id} onClick={() => select('sticker:' + id)}>
        <CommunityIcon id={community.id} name={label} avatar={'sticker:' + id} />
      </button>)}
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
  </fieldset>;
}

export function CreateCommunityDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (community: Community) => void }) {
  const [name, setName] = useState('');
  const [address, setAddress] = useState<string>();
  const [avatarDraft, setAvatarDraft] = useState<AvatarDraft>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const suggestedAddress = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-/, '').slice(0, 48).replace(/-$/, '');

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const community = await send<Community>('/api/communities', 'POST', communityForm(event.currentTarget, avatarDraft));
      onCreated(community);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  return <Modal title="Create a community" className="community-create-dialog" onClose={() => { if (!busy) onClose(); }}>
    <form className="community-form" onSubmit={event => void create(event)}>
      <label>Community name<input name="name" value={name} onChange={event => setName(event.target.value)} maxLength={80} required /></label>
      <label>Community address
        <span className="community-address"><span aria-hidden="true">/c/</span><input name="id" value={address ?? suggestedAddress}
          onChange={event => setAddress(event.target.value.toLowerCase())} maxLength={48} pattern="[a-z0-9]+(-[a-z0-9]+)*"
          title="Use lowercase letters, numbers, and single hyphens between words." required /></span>
      </label>
      <label>Description<textarea name="description" rows={2} maxLength={400} required /></label>
      <label>Rules (optional)<textarea name="rules" rows={3} maxLength={2000} /></label>
      <AvatarPicker community={{ id: address ?? suggestedAddress, name }} draft={avatarDraft} onChange={setAvatarDraft} disabled={busy} />
      {error && <p className="form-error" role="alert">{error}</p>}
      <button type="submit" className="button button-accent" disabled={busy}>{busy ? 'Creating…' : 'Create community'}</button>
    </form>
  </Modal>;
}

export function CommunityHeader({ id, accountId, order, joined, onOrder, onMembership, onCreate, onModerated }: {
  id: string;
  accountId?: string;
  order: CommunityOrder;
  joined: boolean;
  onOrder: (next: CommunityOrder) => void;
  onMembership: (id: string, joined: boolean) => Promise<void>;
  onCreate: () => void;
  onModerated: () => void;
}) {
  const [details, setDetails] = useState<CommunityDetails | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [showTools, setShowTools] = useState(false);
  const endpoint = '/api/communities/' + id;
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    request<CommunityDetails>(endpoint, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setDetails(value); })
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [endpoint, accountId, revision]);

  async function membership() {
    setBusy(true);
    setError('');
    try { await onMembership(id, !joined); setRevision(value => value + 1); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  return <section className="community-header" aria-label="Community">
    {error && <p className="form-error" role="alert">{error} {!details &&
      <button className="button" type="button" onClick={() => setRevision(value => value + 1)}>Retry</button>}</p>}
    {details ? <>
      <div className="community-heading">
        <div className="community-identity">
          <CommunityIcon {...details} />
          <div><h1>{details.name}</h1><p>{details.description}</p>
            <span className="muted">{details.members} {details.members === 1 ? 'member' : 'members'}{details.owner ? ' · You own this community' : ''}</span></div>
        </div>
        <div className="community-actions">
          <button className={joined ? 'button' : 'button button-accent'} type="button" disabled={busy} aria-pressed={joined}
            onClick={() => void membership()}>{joined ? 'Leave' : 'Join'}</button>
          <button className="button" type="button" disabled={details.restricted} onClick={onCreate}>New post</button>
        </div>
      </div>
      {details.restricted && <p className="muted">Your posting access is restricted in this community.</p>}
      {details.rules && <details><summary>Community rules</summary><p className="community-rules">{details.rules}</p></details>}
      {details.pinned && <a className="community-pinned" href={postPath(details.pinned.id)}>
        <Pin size={18} aria-hidden="true" /><span><small>Pinned</small><strong>{details.pinned.title}</strong></span>
      </a>}
      {details.moderator && <button className="button" type="button" aria-expanded={showTools} onClick={() => setShowTools(!showTools)}>
        <ShieldCheck size={17} aria-hidden="true" /> {details.owner ? 'Manage community' : 'Moderator tools'}
      </button>}
      {details.moderator && showTools && <CommunityModeration key={accountId} endpoint={endpoint} details={details} onChange={() => {
        setRevision(value => value + 1);
        onModerated();
      }} />}
      <div className="community-sort" role="group" aria-label="Sort community posts">
        <button className="button" type="button" aria-pressed={order === 'new'} onClick={() => onOrder('new')}>New</button>
        <button className="button" type="button" aria-pressed={order === 'top'} onClick={() => onOrder('top')}>Top</button>
      </div>
    </> : !error && <p role="status">Loading community…</p>}
  </section>;
}

interface ModerationPage {
  posts: { id: string; title: string; author: string | null; reports: string[]; pinned: boolean; reason: string | null }[];
  nextOffset: number | null;
  restrictions: { handle: string; reason: string }[];
}

function CommunityModeration({ endpoint, details, onChange }: { endpoint: string; details: CommunityDetails; onChange: () => void }) {
  const [view, setView] = useState<'reported' | 'posts' | 'removed'>('reported');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<ModerationPage | null>(null);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionPost, setActionPost] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setPage(null);
    request<ModerationPage>(endpoint + '/moderation?' + new URLSearchParams({ view, offset: String(offset) }), { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setPage(result); })
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [endpoint, offset, revision, view]);

  async function update(path: string, body: object) {
    setBusy(true);
    setError('');
    try {
      await send(endpoint + path, 'PUT', body);
      setActionPost(null);
      setRevision(current => current + 1);
      onChange();
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  function submit(event: FormEvent<HTMLFormElement>, path: string, defaults: object = {}) {
    event.preventDefault();
    void update(path, { ...defaults, ...Object.fromEntries(new FormData(event.currentTarget)) });
  }

  return <div className="community-tools">
    <h2>{details.owner ? 'Manage community' : 'Moderator tools'}</h2>
    {details.owner && <CommunityOwnerSettings endpoint={endpoint} details={details} onChange={onChange} />}
    <form className="community-form" onSubmit={event => submit(event, '/rules')}>
      <label>Rules<textarea name="rules" defaultValue={details.rules} rows={3} maxLength={2000} /></label>
      <button className="button" type="submit" disabled={busy}>Save rules</button>
    </form>
    <h3>Posting restrictions</h3>
    <form className="community-form" onSubmit={event => submit(event, '/restrictions', { restricted: true })}>
      <label>Username<input name="handle" required maxLength={28} /></label>
      <label>Reason<input name="reason" required minLength={3} maxLength={300} /></label>
      <button className="button" type="submit" disabled={busy}>Restrict posting</button>
    </form>
    {page?.restrictions.map(item => <div className="community-action-row" key={item.handle}>
      <span>@{item.handle} · {item.reason}</span>
      <button className="button" type="button" disabled={busy} onClick={() => void update('/restrictions',
        { handle: item.handle, restricted: false })}>Lift restriction</button>
    </div>)}
    <h3>Post queue</h3>
    <label>Show <select value={view} onChange={event => {
      setView(event.target.value as typeof view); setOffset(0); setError(''); setActionPost(null);
    }}>
      <option value="reported">Reported posts</option>
      <option value="posts">Published posts</option>
      <option value="removed">Community removals</option>
    </select></label>
    {error && <p className="form-error" role="alert">{error} {!page &&
      <button className="button" type="button" onClick={() => { setError(''); setRevision(value => value + 1); }}>Retry queue</button>}</p>}
    {!page && !error && <p role="status">Loading queue…</p>}
    {page?.posts.length === 0 && <p className="muted">No posts in this queue.</p>}
    {page?.posts.map(post => {
      const path = '/posts/' + post.id + '/moderation';
      return <article className="community-queue-item" key={post.id}>
        <h4>{post.reason ? post.title : <a href={postPath(post.id)}>{post.title}</a>}</h4>
        {post.author && <p>@{post.author}</p>}
        {post.reason && <p>{post.reason}</p>}
        {post.reports.length > 0 && <ul>{post.reports.map((report, index) => <li key={index}>{report}</li>)}</ul>}
        <div className="community-actions">
          {post.reason ? <button className="button" type="button" disabled={busy}
            onClick={() => void update(path, { action: 'restore' })}>Restore</button> : <>
            <button className="button" type="button" disabled={busy}
              onClick={() => void update(path, { action: post.pinned ? 'unpin' : 'pin' })}>{post.pinned ? 'Unpin' : 'Pin'}</button>
            {post.reports.length > 0 && <button className="button" type="button" disabled={busy}
              onClick={() => void update(path, { action: 'dismiss' })}>Dismiss reports</button>}
            <button className="button" type="button" disabled={busy} aria-expanded={actionPost === post.id}
              onClick={() => setActionPost(actionPost === post.id ? null : post.id)}>Remove</button>
          </>}
        </div>
        {actionPost === post.id && <form className="community-form" onSubmit={event => submit(event, path, { action: 'hide' })}>
          <label>Removal reason<input name="reason" minLength={3} maxLength={300} required /></label>
          <button className="button" type="submit" disabled={busy}>Confirm removal</button>
        </form>}
      </article>;
    })}
    <div className="community-actions">
      {offset > 0 && <button className="button" type="button" onClick={() => setOffset(value => Math.max(0, value - 20))}>Previous</button>}
      {page?.nextOffset != null && <button className="button" type="button" onClick={() => setOffset(page.nextOffset!)}>Next</button>}
    </div>
    <CommentQueue endpoint={endpoint} />
  </div>;
}

function CommunityOwnerSettings({ endpoint, details, onChange }: { endpoint: string; details: CommunityDetails; onChange: () => void }) {
  const [moderators, setModerators] = useState<string[]>();
  const [avatarDraft, setAvatarDraft] = useState<AvatarDraft>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const moderatorPath = endpoint + '/moderators';

  useEffect(() => {
    const controller = new AbortController();
    request<{ moderators: string[] }>(moderatorPath, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setModerators(result.moderators); })
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [moderatorPath, revision]);

  async function update(path: string, body: object, message: string) {
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await send(path, 'PUT', body);
      setStatus(message);
      if (path === moderatorPath) setRevision(value => value + 1);
      else { setAvatarDraft(undefined); onChange(); }
      return true;
    } catch (failure) { setError((failure as Error).message); return false; }
    finally { setBusy(false); }
  }

  async function addModerator(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const handle = new FormData(form).get('handle');
    if (await update(moderatorPath, { handle, enabled: true }, 'Moderator added.')) form.reset();
  }

  return <section className="community-owner-settings" aria-label="Owner settings">
    <h3>Community details</h3>
    <form className="community-form" onSubmit={event => {
      event.preventDefault();
      void update(endpoint + '/settings', communityForm(event.currentTarget, avatarDraft), 'Community details saved.');
    }}>
      <label>Community name<input name="name" defaultValue={details.name} maxLength={80} required /></label>
      <label>Description<textarea name="description" defaultValue={details.description} rows={2} maxLength={400} required /></label>
      <AvatarPicker community={details} draft={avatarDraft} onChange={setAvatarDraft} disabled={busy} />
      <button className="button" type="submit" disabled={busy}>Save details</button>
    </form>
    <h3>Moderators</h3>
    <form className="community-form" onSubmit={event => void addModerator(event)}>
      <label>Moderator username<input name="handle" maxLength={28} required /></label>
      <button className="button" type="submit" disabled={busy}>Add moderator</button>
    </form>
    {moderators?.map(handle => <div className="community-action-row" key={handle}>
      <span>@{handle}</span>
      <button className="button" type="button" disabled={busy} aria-label={`Remove @${handle} as moderator`}
        onClick={() => void update(moderatorPath, { handle, enabled: false }, 'Moderator removed.')}>Remove</button>
    </div>)}
    {error && <p className="form-error" role="alert">{error} {!moderators && <button className="button" type="button"
      onClick={() => { setError(''); setRevision(value => value + 1); }}>Retry moderator list</button>}</p>}
    {status && <p role="status">{status}</p>}
  </section>;
}

function CommentQueue({ endpoint }: { endpoint: string }) {
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<{
    comments: { id: string; post: string; body: string; title: string; reports: string[]; removed: boolean }[];
    nextOffset: number | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const url = endpoint + '/comments';
  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    request<NonNullable<typeof data>>(url + '/moderation?offset=' + offset, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setData(result); })
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [url, offset, revision]);

  async function update(id: string, action: 'restore' | 'hide' | 'dismiss') {
    setBusy(true);
    setError('');
    try {
      await send(url + '/' + id + '/moderation', 'PUT', { action });
      setRevision(value => value + 1);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  return <section className="community-tools">
    <h3>Comment queue</h3>
    {error && <p role="alert" className="form-error">{error} {!data && <button className="button" type="button"
      onClick={() => { setError(''); setRevision(value => value + 1); }}>Retry comments</button>}</p>}
    {!data && !error && <p role="status">Loading comment queue…</p>}
    {data?.comments.length === 0 && <p className="muted">No reported or removed comments.</p>}
    {data?.comments.map(comment => <article className="community-queue-item" key={comment.id}>
      <h4><a href={postPath(comment.post) + '#comment-' + comment.id}>{comment.title}</a></h4>
      <p>{comment.body || 'GIF reply'}</p>
      {comment.reports.length > 0 && <ul>{comment.reports.map((report, index) => <li key={index}>{report}</li>)}</ul>}
      <div className="community-actions">
        <button className="button" type="button" disabled={busy}
          onClick={() => void update(comment.id, comment.removed ? 'restore' : 'hide')}>{comment.removed ? 'Restore comment' : 'Remove comment'}</button>
        {!comment.removed && <button className="button" type="button" disabled={busy}
          onClick={() => void update(comment.id, 'dismiss')}>Dismiss comment reports</button>}
      </div>
    </article>)}
    <div className="community-actions">
      {offset > 0 && <button className="button" type="button" onClick={() => setOffset(value => Math.max(0, value - 20))}>Previous comments</button>}
      {data?.nextOffset != null && <button className="button" type="button" onClick={() => setOffset(data.nextOffset!)}>Next comments</button>}
    </div>
  </section>;
}

export function CommunityAppeal({ postId }: { postId: string }) {
  const [info, setInfo] = useState<{ reason: string; status: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const endpoint = '/api/posts/' + postId + '/community-appeal';
  useEffect(() => {
    const controller = new AbortController();
    request<NonNullable<typeof info>>(endpoint, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setInfo(result); }).catch(() => {});
    return () => controller.abort();
  }, [endpoint]);
  if (!info) return null;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = new FormData(event.currentTarget).get('body');
    setBusy(true);
    setError('');
    try {
      const result = await send<{ status: string }>(endpoint, 'PUT', { body });
      setInfo(current => current && { ...current, status: result.status });
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="community-tools">
    <h2>Community removal</h2>
    <p>{info.reason}</p>
    {info.status ? <p role="status">{info.status === 'pending' ? 'Your appeal is awaiting review.' : 'The removal was upheld.'}</p>
      : <form className="community-form" onSubmit={submit}>
        <label>Why should this post be restored?<textarea name="body" minLength={3} maxLength={1000} required /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="button" type="submit" disabled={busy}>Send appeal</button>
      </form>}
  </section>;
}
