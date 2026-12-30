import { useEffect, useId, useRef, useState, type CSSProperties, type FormEvent, type MouseEvent } from 'react';
import { Bookmark, Download, Heart, MessageCircle, Play, Share2, Volume2, VolumeX } from 'lucide-react';
import { ApiError, type Account, type Comment, type Community, type Post, type Vote, postPath, request, send, timeAgo } from './community';
import { AuthorName } from './Profile';
import { GifPicker } from './GifPicker';
import { klipyCustomerId, klipyGifs, klipySlugKey, registerKlipyShare, type KlipyGif } from './klipy';
import type { OptimisticReactions } from './useOptimisticReactions';
import { playPostVideoInView } from './postVideoPlayback';

export function CommunityIcon({ id, name }: { id: string; name: string }) {
  return <span aria-hidden="true" className={`community-icon tone-${id}`}>{name[0]}</span>;
}

function PostVideo({ post, detail, onError }: { post: Post; detail: boolean; onError: () => void }) {
  const [ratio, setRatio] = useState<number>();
  const [muted, setMuted] = useState(true);
  const [playing, setPlaying] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const player = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (frame.current && player.current) return playPostVideoInView(frame.current, player.current);
  }, []);

  function togglePlayback() {
    const video = player.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => {});
    else video.pause();
  }

  function toggleSound() {
    const video = player.current;
    if (!video) return;
    video.muted = !video.muted;
    setMuted(video.muted);
    if (!video.muted && video.paused) void video.play().catch(() => {});
  }

  function toggleFullscreen() {
    const element = frame.current;
    if (document.fullscreenElement === element) void document.exitFullscreen().catch(() => {});
    else void element?.requestFullscreen?.().catch(() => {});
  }

  return (
    <div ref={frame} className="post-media post-media-video" style={{ '--video-ratio': ratio } as CSSProperties}>
      <video ref={player} src={post.media} poster={post.poster ?? undefined} muted={muted} playsInline
        preload={detail ? 'metadata' : 'none'} aria-label={post.alt} onError={onError}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
        onVolumeChange={({ currentTarget }) => setMuted(currentTarget.muted)}
        onLoadedMetadata={({ currentTarget }) => {
          if (currentTarget.videoWidth && currentTarget.videoHeight) setRatio(currentTarget.videoWidth / currentTarget.videoHeight);
        }} />
      <button className="video-hit-area" type="button" aria-label={`${playing ? 'Pause' : 'Play'} ${post.title}`}
        aria-keyshortcuts="F" onClick={togglePlayback} onDoubleClick={toggleFullscreen}
        onKeyDown={(event) => {
          if (event.key.toLowerCase() !== 'f' || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
          event.preventDefault();
          toggleFullscreen();
        }} />
      <button className="video-sound" type="button" aria-label={muted ? 'Unmute video' : 'Mute video'} onClick={toggleSound}>
        {muted ? <VolumeX size={19} aria-hidden="true" /> : <Volume2 size={19} aria-hidden="true" />}
      </button>
    </div>
  );
}

export function PostMedia({ post, detail = false, onOpen }: {
  post: Post; detail?: boolean; onOpen?: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div className="media-unavailable">
        <p>Couldn’t play this {post.kind === 'video' ? 'video' : 'image'} here.</p>
        <a href={post.media} target="_blank" rel="noreferrer">Open media file</a>
      </div>
    );
  }
  if (post.kind === 'video') {
    return <PostVideo key={post.media} post={post} detail={detail} onError={() => setFailed(true)} />;
  }
  const image = <img src={post.media} alt={post.alt} loading={detail ? 'eager' : 'lazy'} onError={() => setFailed(true)} />;
  return onOpen
    ? <a href={postPath(post.id)} className="post-media image-preview" onClick={onOpen} aria-label={`Open ${post.title}`}>{image}</a>
    : <div className="post-media post-media-detail">{image}</div>;
}

export interface PostActions {
  vote: Vote;
  score: number;
  saved: boolean;
  onVote: () => void;
  onSave: () => void;
  onShare: (post: Post) => void;
}

function PostToolbar({ post, actions, onOpen }: {
  post: Post; actions: PostActions; onOpen?: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  return (
    <div className="post-actions">
      <div className="post-actions-group">
        <button className="action-button moxie-action" type="button"
          aria-label={`${actions.vote === 1 ? 'Remove your Moxie' : 'Give a Moxie'} (${actions.score} total)`}
          aria-pressed={actions.vote === 1} onClick={actions.onVote}>
          <Heart size={19} aria-hidden="true" /> <span>{actions.score} Moxies</span>
        </button>
        <a className="action-button" href={onOpen ? `${postPath(post.id)}#comments` : '#comments'}
          aria-label={`Comments on ${post.title} (${post.commentCount} total)`} onClick={onOpen}>
          <MessageCircle size={19} aria-hidden="true" /> <span>{post.commentCount} Comments</span>
        </a>
      </div>
      <div className="post-actions-group">
        {!onOpen && (
          <a className="action-button" href={post.media.startsWith('/api/media/r2/') ? post.media + '?download=1' : post.media}
            download aria-label="Download meme"><Download size={19} aria-hidden="true" /><span>Download</span></a>
        )}
        <button className="action-button" type="button" aria-label="Share post" onClick={() => actions.onShare(post)}>
          <Share2 size={19} aria-hidden="true" /> <span>Share</span>
        </button>
        <button className="action-button save-action" type="button" aria-pressed={actions.saved}
          aria-label={actions.saved ? 'Remove saved post' : 'Save post'} onClick={actions.onSave}>
          <Bookmark size={19} aria-hidden="true" />
          <span>{actions.saved ? 'Saved' : 'Save'}</span>
        </button>
      </div>
    </div>
  );
}

export function PostCard({ post, community, actions, onOpen, onCommunity }: {
  post: Post;
  community: Community;
  actions: PostActions;
  onOpen: (event: MouseEvent<HTMLAnchorElement>, post: Post) => void;
  onCommunity: (id: string) => void;
}) {
  return (
    <article className="post">
      <header className="post-head">
        <CommunityIcon id={community.id} name={community.name} />
        <div className="post-byline">
          <button type="button" onClick={() => onCommunity(community.id)}>{community.name}</button>
          <span><AuthorName id={post.authorId} name={post.author} /> · {timeAgo(post.createdAt)}</span>
        </div>
        {post.kind === 'video' && <span className="media-label"><Play size={12} aria-hidden="true" /> Video</span>}
      </header>
      <h2 className="post-title"><a href={postPath(post.id)} onClick={(event) => onOpen(event, post)}>{post.title}</a></h2>
      {post.body && <p className="post-caption">{post.body}</p>}
      <PostMedia post={post} onOpen={(event) => onOpen(event, post)} />
      <PostToolbar post={post} actions={actions} onOpen={(event) => onOpen(event, post)} />
    </article>
  );
}

function orderComments(comments: Comment[]) {
  const ids = new Set(comments.map(({ id }) => id));
  const replies = new Map<string, Comment[]>();
  const roots: Comment[] = [];
  for (const comment of comments) {
    if (!comment.parentId || !ids.has(comment.parentId)) {
      roots.push(comment);
      continue;
    }
    const siblings = replies.get(comment.parentId) ?? [];
    siblings.push(comment);
    replies.set(comment.parentId, siblings);
  }
  const ordered: Comment[] = [];
  function visit(comment: Comment) {
    ordered.push(comment);
    replies.get(comment.id)?.forEach(visit);
  }
  roots.forEach(visit);
  return ordered;
}

type Participate = (resume?: (account: Account) => void, expired?: boolean) => boolean;

function PostReport({ postId, onParticipate }: { postId: string; onParticipate: Participate }) {
  const reasonId = useId();
  const [category, setCategory] = useState('');
  const [sending, setSending] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending || confirmation) return;
    const reason = category === 'other' ? String(new FormData(event.currentTarget).get('details') ?? '').trim() : category;
    if (reason.length < 3) {
      setError('Enter a reason with at least 3 characters.');
      return;
    }
    setError('');
    const resume = async () => {
      setSending(true);
      try {
        const result = await send<{ alreadyReported: boolean }>(`/api/posts/${encodeURIComponent(postId)}/report`, 'POST', { reason });
        setConfirmation(result.alreadyReported ? 'You already reported this post.' : 'Report sent to moderators.');
      } catch (reason) {
        if (reason instanceof ApiError && reason.status === 401) onParticipate(resume, true);
        else setError((reason as Error).message);
      } finally {
        setSending(false);
      }
    };
    if (onParticipate(resume)) void resume();
  }

  return (
    <details className="post-report">
      <summary>Report post</summary>
      {confirmation ? <p role="status">{confirmation}</p> : (
        <form className="comment-form" onSubmit={submit}>
          <div>
            <label htmlFor={reasonId}>Reason</label>
            <select id={reasonId} value={category} onChange={(event) => { setCategory(event.target.value); setError(''); }} required disabled={sending}>
              <option value="">Choose a reason</option>
              <option value="Spam">Spam</option>
              <option value="other">Something else</option>
            </select>
          </div>
          {category === 'other' && <label>Details<input name="details" required minLength={3} maxLength={300} disabled={sending} /></label>}
          <button className="button" type="submit" disabled={sending}>{sending ? 'Sending…' : 'Send report'}</button>
          {error && <p className="form-error" role="alert">{error}</p>}
        </form>
      )}
    </details>
  );
}

export function PostPage({ post, community, actions, accountId, onUpdated, platform, onParticipate, refreshToken, reactions }: {
  post: Post;
  community: Community;
  actions: PostActions;
  accountId?: string;
  onUpdated: (post: Post) => void;
  platform: boolean;
  onParticipate: Participate;
  refreshToken: number;
  reactions: OptimisticReactions;
}) {
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [commentsReadRevision, setCommentsReadRevision] = useState(0);
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<Comment | null>(null);
  const commentInput = useRef<HTMLTextAreaElement>(null);
  const commentRevision = useRef(0);
  const [gifPickerOpen, setGifPickerOpen] = useState(false);
  const [selectedGif, setSelectedGif] = useState<{ gif: KlipyGif; query: string } | null>(null);
  const [appKey, setAppKey] = useState<string | null>();
  const [gifConfigAttempt, setGifConfigAttempt] = useState(0);
  const [customerId, setCustomerId] = useState('');
  const [commentGifs, setCommentGifs] = useState<Map<string, KlipyGif>>(new Map());
  const [gifSlugs, setGifSlugs] = useState('');
  const [loadingError, setLoadingError] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [likeError, setLikeError] = useState('');
  const [reload, setReload] = useState(0);
  const url = `/api/posts/${post.id}/comments`;

  useEffect(() => {
    const controller = new AbortController();
    request<{ appKey: string | null }>('/api/klipy/config', { signal: controller.signal })
      .then(({ appKey: key }) => {
        if (controller.signal.aborted) return;
        if (key) setCustomerId(klipyCustomerId());
        setAppKey(key);
      }).catch(() => { if (!controller.signal.aborted) setAppKey(null); });
    return () => controller.abort();
  }, [gifConfigAttempt]);

  useEffect(() => {
    if (!appKey || !gifSlugs) return;
    const controller = new AbortController();
    const slugs = gifSlugs.split(',');
    for (let i = 0; i < slugs.length; i += 24) {
      const params = new URLSearchParams({ slugs: slugs.slice(i, i + 24).join(',') });
      klipyGifs(appKey, 'items', params, controller.signal).then(({ gifs }) => {
        if (controller.signal.aborted) return;
        setCommentGifs((previous) => new Map([...previous, ...gifs.map((gif) => [klipySlugKey(gif.slug), gif] as const)]));
      }).catch(() => {});
    }
    return () => controller.abort();
  }, [appKey, gifSlugs]);

  useEffect(() => {
    const controller = new AbortController();
    const revision = commentRevision.current;
    const readRevision = reactions.readRevision();
    request<Comment[]>(url, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted || revision !== commentRevision.current) return;
      setComments(result);
      setCommentsReadRevision(readRevision);
      setGifSlugs([...new Set(result.flatMap((comment) => comment.gifSlug ? [comment.gifSlug] : []))].join(','));
    }).catch((reason: Error) => { if (!controller.signal.aborted) setLoadingError(reason.message); });
    return () => controller.abort();
  }, [url, reload, accountId, refreshToken]);

  useEffect(() => {
    if (comments && location.hash.startsWith('#comment-')) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, [Boolean(comments)]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if ((!draft.trim() && !selectedGif) || sending) return;
    const resume = () => void publishComment();
    if (onParticipate(resume)) resume();
  }

  async function publishComment() {
    setSending(true);
    setError('');
    try {
      const result = await send<{ comment: Comment; post: Post }>(url, 'POST', {
        body: draft, gifSlug: selectedGif?.gif.slug, parentId: replyTo?.id,
      });
      if (selectedGif && appKey) {
        const { gif, query } = selectedGif;
        setCommentGifs((previous) => new Map(previous).set(klipySlugKey(gif.slug), gif));
        registerKlipyShare(appKey, customerId, gif.slug, query);
      }
      commentRevision.current++;
      setComments((existing) => (existing ?? []).some(({ id }) => id === result.comment.id) ? existing : [...(existing ?? []), result.comment]);
      onUpdated(result.post);
      setDraft('');
      setSelectedGif(null);
      setReplyTo(null);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) onParticipate(() => void publishComment(), true);
      else setError((reason as Error).message);
    } finally {
      setSending(false);
    }
  }

  function likeComment(path: string, baseline: boolean) {
    setLikeError('');
    const desired = !reactions.optimistic(path, baseline);
    function enqueue(owner: string, value: boolean, confirmed?: boolean) {
      reactions.enqueue({
        path, accountId: owner, baseline: confirmed, desired: value,
        write: async (next, signal) => {
          const result = await send<{ liked: boolean; likes: number }>(path, 'PUT', { liked: next }, signal);
          return { value: result.liked, count: result.likes };
        },
        onError: (error, intended) => {
          if (error instanceof ApiError && error.status === 401) onParticipate(next => enqueue(next.id, intended === true), true);
          else setLikeError((error as Error).message);
        },
      });
    }
    if (accountId) enqueue(accountId, desired, baseline);
    else onParticipate(next => enqueue(next.id, desired));
  }

  return (
    <article className="post post-page">
      <p className="thread-meta">{community.name} · <AuthorName id={post.authorId} name={post.author} /> · {timeAgo(post.createdAt)}</p>
      <h1 className="post-page-title">{post.title}</h1>
      {post.body && <p className="post-caption">{post.body}</p>}
      <PostMedia post={post} detail />
      <PostToolbar post={post} actions={actions} />
      {platform && <PostReport postId={post.id} onParticipate={onParticipate} />}
      <section id="comments" className="discussion" aria-labelledby="comments-title">
        <h3 id="comments-title">Comments <span>{post.commentCount}</span></h3>
        <form className="comment-form" onSubmit={submit}>
          {replyTo && <div className="reply-context">
            <span>Replying to <strong>{replyTo.author}</strong></span>
            <button type="button" className="text-button" onClick={() => setReplyTo(null)}>Cancel reply</button>
          </div>}
          <label>{replyTo ? 'Reply' : 'Comment'}<textarea ref={commentInput} value={draft} maxLength={700} required={!selectedGif}
            placeholder={replyTo ? 'Write a reply…' : 'Add a comment…'} onChange={(event) => setDraft(event.target.value)} /></label>
          <div className="comment-form-actions">
            <button className="button" type="button" aria-expanded={gifPickerOpen}
              onClick={() => {
                if (gifPickerOpen) { setGifPickerOpen(false); return; }
                if (appKey === null) { setAppKey(undefined); setGifConfigAttempt((attempt) => attempt + 1); }
                setGifPickerOpen(true);
              }}>{gifPickerOpen ? 'Close GIF picker' : 'Add GIF'}</button>
            <button className="button button-accent" type="submit" disabled={(!draft.trim() && !selectedGif) || sending || comments === null}>
              {sending ? 'Posting…' : replyTo ? 'Post reply' : 'Post comment'}
            </button>
          </div>
          {gifPickerOpen && appKey === undefined && <p className="muted" role="status">Connecting to GIF search…</p>}
          {gifPickerOpen && appKey === null && <p className="form-error" role="alert">GIF search is unavailable right now.</p>}
          {appKey && gifPickerOpen && <GifPicker appKey={appKey} customerId={customerId} onSelect={(gif, query) => {
            setSelectedGif({ gif, query });
            setGifPickerOpen(false);
          }} />}
          {selectedGif && <div className="gif-attachment">
            <img src={selectedGif.gif.preview} alt={selectedGif.gif.title} />
            <button type="button" className="button" onClick={() => setSelectedGif(null)}>Remove GIF</button>
          </div>}
          {error && <p className="form-error" role="alert">{error}</p>}
        </form>
        {loadingError && <p role="alert">{loadingError} <button type="button" className="text-button" onClick={() => { setLoadingError(''); setReload((old) => old + 1); }}>Retry</button></p>}
        {comments === null && !loadingError && <p className="muted" role="status">Loading comments…</p>}
        {comments?.length === 0 && <p className="muted">Start the conversation.</p>}
        {likeError && <p className="form-error" role="alert">{likeError}</p>}
        {comments && comments.length > 0 && (
          <ul className="comment-list">
            {orderComments(comments).map((comment) => {
              const gif = comment.gifSlug ? commentGifs.get(klipySlugKey(comment.gifSlug)) : undefined;
              const likePath = `${url}/${comment.id}/like`;
              const confirmed = reactions.confirmedAfter(likePath, commentsReadRevision);
              const baseline = confirmed ? confirmed.value === true : Boolean(comment.liked);
              const liked = reactions.optimistic(likePath, baseline);
              const count = (confirmed?.count ?? comment.likes ?? 0) + Number(liked) - Number(baseline);
              return <li key={comment.id} id={`comment-${comment.id}`} className={comment.parentId ? 'comment-reply' : undefined}>
                <div><strong><AuthorName id={comment.authorId} name={comment.author} /></strong><span>{timeAgo(comment.createdAt)}</span></div>
                {comment.parentAuthor && <p className="comment-parent">In reply to {comment.parentAuthor}</p>}
                {comment.body && <p>{comment.body}</p>}
                {gif && <figure className="comment-gif">
                  <img src={gif.image} alt={gif.title} loading="lazy" />
                  <figcaption>Powered by KLIPY</figcaption>
                </figure>}
                {comment.gifSlug && !gif && <p className="muted">GIF preview unavailable</p>}
                <div className="comment-reply-action">
                  <button type="button" className="text-button" aria-label={`Reply to ${comment.author}`} disabled={sending}
                    onClick={() => { setReplyTo(comment); commentInput.current?.focus(); }}>Reply</button>
                  {platform && <button type="button" className="text-button comment-like" aria-label={liked ? 'Unlike comment' : 'Like comment'}
                    aria-pressed={liked} onClick={() => likeComment(likePath, baseline)}>
                    <Heart size={15} aria-hidden="true" /> {count}</button>}
                </div>
              </li>;
            })}
          </ul>
        )}
      </section>
    </article>
  );
}
