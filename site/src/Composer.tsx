import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Upload } from 'lucide-react';
import { ApiError, type Community, type Post, request, send } from './community';
import { Modal } from './Modal';

const uploadTypes: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  mp4: 'video/mp4', webm: 'video/webm',
};

async function uploadMode() {
  try { return (await request<{ mode: 'r2' | 'disabled' | 'local' }>('/api/uploads/config')).mode; }
  catch (error) {
    if (error instanceof ApiError && error.status === 404) return 'local';
    throw error;
  }
}

export function Composer({ communities, defaultCommunity, asAdmin, onPublished, onClose, onAuthRequired, platform }: {
  communities: Community[];
  defaultCommunity?: string;
  asAdmin?: boolean;
  onPublished: (post: Post) => void;
  onClose: () => void;
  onAuthRequired?: () => void;
  platform?: boolean;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');
  const [posting, setPosting] = useState(false);
  const [queued, setQueued] = useState<string | null>(null);
  const active = useRef(true);
  const remote = useRef<{ file: File; id: string; type: string } | null>(null);
  const isVideo = file?.type.startsWith('video/') || /\.(mp4|webm)$/i.test(file?.name ?? '');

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

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (posting || (!queued && !file)) return;
    setError('');
    if (file && file.size > 25 * 1024 * 1024) {
      setError('Upload a file up to 25 MB.');
      return;
    }
    setPosting(true);
    try {
      let id = queued;
      if (!id) {
        if (!file) return;
        const form = new FormData(event.currentTarget);
        const mode = platform || asAdmin ? await uploadMode() : 'local';
        if (mode === 'disabled') throw new Error('Uploads are unavailable on this deployment.');
        if (mode === 'r2') {
          let staged = remote.current;
          if (staged?.file !== file) {
            const type = uploadTypes[file.name.split('.').pop()?.toLowerCase() ?? ''];
            if (!type) throw new Error('Use a supported image or video file.');
            const { id, uploadUrl, headers } = await send<{ id: string; uploadUrl: string; headers: Record<string, string> }>(
              '/api/uploads/r2/start', 'POST', { type, size: file.size, asAdmin: Boolean(asAdmin) });
            const uploaded = await fetch(uploadUrl, {
              method: 'PUT', headers, body: file, credentials: 'omit', referrerPolicy: 'no-referrer',
            });
            if (!uploaded.ok) throw new Error('Could not upload the file. Try again.');
            staged = { file, id, type };
            remote.current = staged;
          }
          if (!active.current) return;
          const post = await send<Post>(`/api/uploads/r2/${staged.id}/finish`, 'POST', {
            title: form.get('title'), community: form.get('community'), body: form.get('body'), alt: form.get('alt'),
            type: staged.type, asAdmin: Boolean(asAdmin),
          });
          if (active.current) onPublished(post);
          return;
        }
        form.set('media', file);
        const result = await send<Post | { id: string; status: 'queued' }>(asAdmin ? '/api/admin/posts' : '/api/posts', 'POST', form);
        if (!active.current) return;
        if (!('status' in result)) {
          onPublished(result);
          return;
        }
        id = result.id;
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
          throw new Error('Could not process this file. Try a different image or clip.');
        }
        await new Promise((resolve) => window.setTimeout(resolve, 2000));
      }
      if (active.current) setError('Processing is still underway. Check again here or look in your community’s New feed later.');
    } catch (reason) {
      if (active.current) {
        if (reason instanceof ApiError && (reason.status === 409 || reason.status === 415)) remote.current = null;
        if (reason instanceof ApiError && reason.status === 401 && onAuthRequired) onAuthRequired();
        else setError((reason as Error).message);
      }
    } finally {
      if (active.current) setPosting(false);
    }
  }

  return (
    <Modal title={asAdmin ? 'Publish as Memeify' : 'Create a post'} onClose={onClose} className="composer">
      <form onSubmit={publish} className="composer-form">
        {queued ? <p role="status">Your upload was received. It will appear in the community when processing finishes.</p> : <>
          <label>Community
            <select name="community" defaultValue={defaultCommunity ?? ''} required>
              <option value="" disabled>Choose a community</option>
              {communities.map((community) => <option key={community.id} value={community.id}>{community.name}</option>)}
            </select>
          </label>
        <label>Title<input name="title" maxLength={120} placeholder="What’s the meme?" required /></label>
        <label>Caption <span className="muted">(optional)</span><textarea name="body" maxLength={600} rows={2} /></label>
        <label className="upload">
          <span className="upload-heading"><Upload size={18} aria-hidden="true" /> Image or video</span>
          <input type="file" name="media" accept=".jpg,.jpeg,.png,.gif,.webp,.mp4,.webm" required
            onChange={(event) => { setError(''); setFile(event.currentTarget.files?.[0] ?? null); }} />
          <span className="muted">JPG, PNG, GIF, WebP, MP4, or WebM. Up to 25 MB.</span>
        </label>
        {preview && (
          <div className="upload-preview">
            {isVideo
              ? <video src={preview} controls playsInline preload="metadata" aria-label="Video preview" />
              : <img src={preview} alt="Upload preview" />}
          </div>
        )}
        <label>Media description <span className="muted">(optional)</span><input name="alt" maxLength={180} placeholder="Describe what’s in the image or clip" /></label>
        </>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button type="submit" className="button button-accent" disabled={posting || (!file && !queued)}>{
          queued ? (posting ? 'Processing…' : 'Check status') : (posting ? 'Uploading…' : 'Publish post')
        }</button>
      </form>
    </Modal>
  );
}
