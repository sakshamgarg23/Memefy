import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ChevronDown, ImagePlus, Plus, X } from 'lucide-react';
import { ApiError, type Community, type Post, request, send } from './community';
import { Modal } from './Modal';
import { CommunityIcon } from './CommunityIcon';
import './composer.css';

const uploadTypes: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  mp4: 'video/mp4', webm: 'video/webm',
};
const uploadLimit = 25 * 1024 * 1024;

function mediaType(file: File) {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  return Object.hasOwn(uploadTypes, extension) ? uploadTypes[extension] : undefined;
}

function mediaSize(size: number) {
  return size < 1024 * 1024
    ? `${Math.max(1, Math.round(size / 1024))} KB`
    : `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(size / (1024 * 1024))} MB`;
}

async function uploadMode() {
  try { return (await request<{ mode: 'r2' | 'disabled' | 'local' }>('/api/uploads/config')).mode; }
  catch (error) {
    if (error instanceof ApiError && error.status === 404) return 'local';
    throw error;
  }
}

export function Composer({ communities, defaultCommunity, asAdmin, onPublished, onClose, onAuthRequired, signInRequired, platform }: {
  communities: Community[];
  defaultCommunity?: string;
  asAdmin?: boolean;
  onPublished: (post: Post) => void;
  onClose: () => void;
  onAuthRequired?: (expired?: boolean) => void;
  signInRequired?: boolean;
  platform?: boolean;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');
  const [posting, setPosting] = useState(false);
  const [queued, setQueued] = useState<string | null>(null);
  const [selectedCommunity, setSelectedCommunity] = useState(defaultCommunity ?? '');
  const titleId = useId();
  const communityId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const active = useRef(true);
  const remote = useRef<{ file: File; id: string; type: string } | null>(null);
  const textPostId = useRef<string>(undefined);
  const isVideo = file && mediaType(file)?.startsWith('video/');
  const community = communities.find(({ id }) => id === selectedCommunity);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  useEffect(() => {
    if (!file) {
      setPreview('');
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    if (asAdmin) return;
    const previousTitle = document.title;
    const skipLink = document.querySelector('.skip-link');
    const previousTarget = skipLink?.getAttribute('href');
    document.title = 'Create a post · Moxio';
    skipLink?.setAttribute('href', '#create-post');
    heading.current?.focus({ preventScroll: true });
    return () => {
      document.title = previousTitle;
      if (previousTarget) skipLink?.setAttribute('href', previousTarget);
    };
  }, [asAdmin]);

  function chooseFile(input: HTMLInputElement) {
    const selected = input.files?.[0];
    if (!selected) return;
    input.value = '';
    setError('');
    setPreview('');
    remote.current = null;
    if (!mediaType(selected) || selected.size === 0 || selected.size > uploadLimit) {
      setFile(null);
      setError(selected.size > uploadLimit ? 'Choose a file up to 25 MB.' : 'Choose a supported image or video file.');
      return;
    }
    setFile(selected);
  }

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (posting || signInRequired || (!queued && !file && !platform)) return;
    setError('');
    setPosting(true);
    try {
      let id = queued;
      if (!id) {
        const form = new FormData(event.currentTarget);
        if (!file) {
          const post = await send<Post>('/api/posts/text', 'POST', {
            id: textPostId.current ??= crypto.randomUUID(), title: form.get('title'),
            community: form.get('community'), body: form.get('body'), asAdmin: Boolean(asAdmin),
          });
          if (active.current) onPublished(post);
          return;
        }
        const mode = platform || asAdmin ? await uploadMode() : 'local';
        if (!active.current) return;
        if (mode === 'disabled') throw new Error('Uploads are unavailable on this deployment.');
        if (mode === 'r2') {
          let staged = remote.current;
          if (staged?.file !== file) {
            const type = mediaType(file);
            if (!type) throw new Error('Use a supported image or video file.');
            const { id, uploadUrl, headers } = await send<{ id: string; uploadUrl: string; headers: Record<string, string> }>(
              '/api/uploads/r2/start', 'POST', { type, size: file.size, community: form.get('community'), asAdmin: Boolean(asAdmin) });
            if (!active.current) return;
            const uploaded = await fetch(uploadUrl, {
              method: 'PUT', headers, body: file, credentials: 'omit', referrerPolicy: 'no-referrer',
            });
            if (!uploaded.ok) throw new Error('Could not upload the file. Try again.');
            staged = { file, id, type };
            remote.current = staged;
          }
          if (!active.current) return;
          const result = await send<Post | { id: string; status: 'queued' }>(`/api/uploads/r2/${staged.id}/finish`, 'POST', {
            title: form.get('title'), community: form.get('community'), body: form.get('body'), alt: form.get('alt'),
            type: staged.type, asAdmin: Boolean(asAdmin),
          });
          if (!active.current) return;
          if (!('status' in result)) {
            onPublished(result);
            return;
          }
          id = result.id;
        } else {
          form.set('media', file);
          const result = await send<Post | { id: string; status: 'queued' }>(asAdmin ? '/api/admin/posts' : '/api/posts', 'POST', form);
          if (!active.current) return;
          if (!('status' in result)) {
            onPublished(result);
            return;
          }
          id = result.id;
        }
        setQueued(id);
      }
      const deadline = Date.now() + 120_000;
      while (active.current && Date.now() < deadline) {
        const { status, post } = await request<{ status: string; post?: Post }>(`/api/uploads/${id}`);
        if (!active.current) return;
        if (post) {
          onPublished(post);
          return;
        }
        if (status === 'failed') {
          setFile(null);
          setQueued(null);
          remote.current = null;
          throw new Error('Could not process this file. Try a different image or clip.');
        }
        await new Promise((resolve) => window.setTimeout(resolve, 2000));
      }
      if (active.current) setError('Processing is still underway. Check again here in a moment.');
    } catch (reason) {
      if (active.current) {
        if (reason instanceof ApiError && (reason.status === 409 || reason.status === 415)) remote.current = null;
        if (reason instanceof ApiError && reason.status === 401 && onAuthRequired) onAuthRequired(true);
        else setError((reason as Error).message);
      }
    } finally {
      if (active.current) setPosting(false);
    }
  }

  const form = (
    <form onSubmit={publish} className="composer-form post-composer-form">
      <fieldset className="post-composer-fields" hidden={Boolean(queued)} disabled={posting || signInRequired || Boolean(queued)}>
        <input ref={picker} type="file" aria-label="Photo or video" accept=".jpg,.jpeg,.png,.gif,.webp,.mp4,.webm" hidden
          onChange={(event) => chooseFile(event.currentTarget)} />
        {file ? <div className="post-composer-media">
          {preview && <div className="post-composer-preview">
            {isVideo
              ? <video src={preview} controls playsInline muted preload="metadata" aria-label="Video preview" />
              : <img src={preview} alt="Upload preview" />}
          </div>}
          <div className="post-composer-media-info">
            <span>{isVideo ? 'Video' : 'Photo'} · {mediaSize(file.size)}</span>
            <button className="button" type="button" onClick={() => picker.current?.click()}>
              <ImagePlus size={17} aria-hidden="true" /> Change media
            </button>
            {platform && <button className="button" type="button" onClick={() => { setFile(null); remote.current = null; }}>
              <X size={17} aria-hidden="true" /> Remove media
            </button>}
          </div>
        </div> : <button className="post-composer-upload" type="button" onClick={() => picker.current?.click()}>
          <ImagePlus size={26} aria-hidden="true" />
          <strong>{platform ? 'Add a photo or video (optional)' : 'Add a photo or video'}</strong>
          <span>JPG, PNG, GIF, WebP, MP4, or WebM · Up to 25 MB</span>
        </button>}
        <label>Title<input name="title" maxLength={120} placeholder={file ? 'What’s the meme?' : 'Give your post a title'} required /></label>
        <div>
          <label htmlFor={communityId}>Community</label>
          <span className="post-composer-community" data-selected={Boolean(community)}>
            {community && <CommunityIcon {...community} />}
            <select id={communityId} name="community" value={community?.id ?? ''} onChange={(event) => setSelectedCommunity(event.target.value)} required>
              <option value="" disabled>Choose a community</option>
              {communities.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
            <ChevronDown size={18} aria-hidden="true" />
          </span>
        </div>
        {file ? <div className="post-composer-options">
          <details>
            <summary><Plus size={17} aria-hidden="true" /> Add caption</summary>
            <textarea aria-label="Caption" name="body" maxLength={600} rows={2} />
          </details>
          <details>
            <summary><Plus size={17} aria-hidden="true" /> Add {isVideo ? 'video' : 'image'} description</summary>
            <input aria-label="Media description" name="alt" maxLength={180} placeholder="Describe what’s in the image or clip" />
          </details>
        </div> : platform && <label>Post text (optional)<textarea name="body" maxLength={600} rows={3} /></label>}
      </fieldset>
      {queued && <p role="status">Your upload was received. It will appear in the community when processing finishes.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="post-composer-footer">
        {signInRequired
          ? <button type="button" className="button button-accent" onClick={() => onAuthRequired?.()}>Sign in to publish</button>
          : <button type="submit" className="button button-accent" disabled={posting || (!file && !queued && !platform)}>
            {queued ? (posting ? 'Processing…' : 'Check status') : (posting ? (file ? 'Uploading…' : 'Publishing…') : 'Publish post')}
          </button>}
      </div>
    </form>
  );

  if (asAdmin) return <Modal title="Publish as Moxio" onClose={onClose}>{form}</Modal>;

  return <main className="post-composer-page" id="create-post" aria-labelledby={titleId} data-clarity-mask="true">
    <header className="post-composer-header">
      <img src="/memeify-cat.webp" width={39} height={39} alt="" />
      <h1 ref={heading} id={titleId} tabIndex={-1}>Create a post</h1>
      <button className="icon-button" type="button" aria-label="Close composer" onClick={onClose}>
        <X size={23} aria-hidden="true" />
      </button>
    </header>
    {form}
  </main>;
}
