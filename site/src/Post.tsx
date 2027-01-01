import { memo, useEffect, useId, useRef, useState, type CSSProperties, type FormEvent, type MouseEvent, type RefCallback } from 'react';
import { ArrowLeft, Bookmark, Download, Ellipsis, Flag, Heart, MessageCircle, Play, Reply, Share2, UserRound, Volume2, VolumeX, X } from 'lucide-react';
import { ApiError, type Account, type Comment, type Community, type Post, type Vote, communityPath, postPath, request, send, timeAgo } from './community';
import { AuthorName } from './Profile';
import { ProfileAvatar } from './ProfileAvatar';
import { CommunityIcon } from './CommunityIcon';
import { GifPicker } from './GifPicker';
import { findReactionGif } from '../shared/media-catalog.mjs';
import { LoadingSkeleton } from './Skeleton';
import { klipyCustomerId, klipyGifs, klipySlugKey, registerKlipyShare, type KlipyGif } from './klipy';
import type { OptimisticReactions } from './useOptimisticReactions';
import { playPostVideo, playPostVideoInView, togglePostVideoSound } from './postVideoPlayback';
import './post-detail.css';
import { imageSources, mediaSizes } from './feed-performance';

function PostVideo({ post, detail, priority, onError }: { post: Post; detail: boolean; priority: boolean; onError: () => void }) {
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
    if (video.paused) void playPostVideo(video).catch(() => {});
    else video.pause();
  }

  function toggleSound() {
    if (player.current) togglePostVideoSound(player.current);
  }

  function toggleFullscreen() {
    const element = frame.current;
    if (document.fullscreenElement === element) void document.exitFullscreen().catch(() => {});
    else void element?.requestFullscreen?.().catch(() => {});
  }

  return (
    <div ref={frame} className="post-media post-media-video" style={{ '--video-ratio': ratio ?? (post.mediaWidth && post.mediaHeight ? post.mediaWidth / post.mediaHeight : undefined) } as CSSProperties}>
      <video ref={player} data-src={post.media} poster={priority || detail ? post.poster ?? undefined : undefined}
        data-poster={post.poster ?? undefined} playsInline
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

export function PostMedia({ post, detail = false, priority = false, onOpen }: {
  post: Post; detail?: boolean; priority?: boolean; onOpen?: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const [failed, setFailed] = useState(false);
  const imageRef = useRef<HTMLImageElement>(null);
  const eager = detail || priority;
  useEffect(() => {
    const image = imageRef.current;
    if (!image || eager) return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      image.sizes = mediaSizes;
      image.srcset = imageSources(post) ?? '';
      image.src = post.mediaVariants?.at(-1)?.src ?? post.media;
      observer.disconnect();
    }, { rootMargin: '250px' });
    observer.observe(image);
    return () => observer.disconnect();
  }, [post, eager]);

  if (post.kind === 'text') return null;
  if (failed) {
    return (
      <div className="media-unavailable">
        <p>Couldn’t play this {post.kind === 'video' ? 'video' : 'image'} here.</p>
        <a href={post.media} target="_blank" rel="noreferrer">Open media file</a>
      </div>
    );
  }
  if (post.kind === 'video') {
    return <PostVideo key={post.media} post={post} detail={detail} priority={priority} onError={() => setFailed(true)} />;
  }
  const image = <img ref={imageRef} src={eager ? post.mediaVariants?.at(-1)?.src ?? post.media : undefined}
    srcSet={eager ? imageSources(post) : undefined} sizes={mediaSizes}
    width={post.mediaWidth ?? undefined} height={post.mediaHeight ?? undefined}
    style={post.mediaWidth && post.mediaHeight ? { aspectRatio: `${post.mediaWidth}/${post.mediaHeight}` } : undefined}
    alt={post.alt} loading="eager" decoding="async"
    fetchPriority={priority || detail ? 'high' : 'auto'} onError={() => setFailed(true)} />;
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

function PostToolbar({ post, actions, onOpen, desktopHome = false }: {
  post: Post; actions: PostActions; onOpen?: (event: MouseEvent<HTMLAnchorElement>) => void; desktopHome?: boolean;
}) {
  return (
    <div className={onOpen ? 'post-actions' : 'post-actions post-detail-actions'}>
      <div className="post-actions-group">
        <button className="action-button moxie-action" type="button"
          aria-label={`${actions.vote === 1 ? 'Remove your Moxie' : 'Give a Moxie'} (${actions.score} total)`}
          aria-pressed={actions.vote === 1} onClick={actions.onVote}>
          <Heart size={19} aria-hidden="true" /> <span className="post-action-count">{onOpen && !desktopHome ? `${actions.score} Moxies` : actions.score.toLocaleString()}</span>
        </button>
        <a className="action-button" href={onOpen ? `${postPath(post.id)}#comments` : '#comments'}
          aria-label={`Comments on ${post.title} (${post.commentCount} total)`} onClick={onOpen}>
          <MessageCircle size={19} aria-hidden="true" /> <span className="post-action-count">{onOpen && !desktopHome ? `${post.commentCount} Comments` : post.commentCount.toLocaleString()}</span>
        </a>
      </div>
      <div className="post-actions-group">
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

export const PostCard = memo(function PostCard({ post, community, actions, onOpen, onCommunity, desktopHome = false, impressionRef, priority = false }: {
  post: Post;
  community: Community;
  actions: PostActions;
  onOpen: (event: MouseEvent<HTMLAnchorElement>, post: Post) => void;
  onCommunity: (id: string) => void;
  desktopHome?: boolean;
  impressionRef?: RefCallback<HTMLElement>;
  priority?: boolean;
  accountId?: string;
}) {
  return (
    <article className="post" data-feed-post={post.id} data-post-impression={post.id} ref={impressionRef}>
      <header className="post-head">
        {desktopHome ? <>
          <PostAvatar id={post.authorAvatarId} />
          <div className="home-post-byline">
            <strong><AuthorName id={post.authorId} name={post.authorId ? `@${post.author}` : post.author} /></strong>
            <button className="text-button home-post-community" type="button" onClick={() => onCommunity(community.id)}>
              <CommunityIcon {...community} />{community.name}
            </button>
            <time dateTime={new Date(post.createdAt).toISOString()}>{timeAgo(post.createdAt)}</time>
          </div>
        </> : <>
          <CommunityIcon {...community} />
          <div className="post-byline">
            <button type="button" onClick={() => onCommunity(community.id)}>{community.name}</button>
            <span><AuthorName id={post.authorId} name={post.author} /> · {timeAgo(post.createdAt)}</span>
          </div>
        </>}
        {post.kind === 'video' && <span className="media-label"><Play size={12} aria-hidden="true" /> Video</span>}
      </header>
      <h2 className="post-title"><a href={postPath(post.id)} onClick={(event) => onOpen(event, post)}>{post.title}</a></h2>
      {post.body && <p className="post-caption">{post.body}</p>}
      <PostMedia post={post} priority={priority} onOpen={(event) => onOpen(event, post)} />
      <PostToolbar post={post} actions={actions} desktopHome={desktopHome} onOpen={(event) => onOpen(event, post)} />
    </article>
  );
}, (before, after) => before.post === after.post && before.community === after.community
  && before.accountId === after.accountId && before.desktopHome === after.desktopHome && before.priority === after.priority
  && before.impressionRef === after.impressionRef && before.onOpen === after.onOpen && before.onCommunity === after.onCommunity
  && before.actions.vote === after.actions.vote && before.actions.score === after.actions.score
  && before.actions.saved === after.actions.saved);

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

function PostAvatar({ id }: { id?: string | null }) {
  return <span className="post-avatar" aria-hidden="true">
    {id ? <ProfileAvatar id={id} /> : <UserRound size={17} />}
  </span>;
}

function PostReport({ postId, commentId, onParticipate, onClose }: {
  postId: string;
  commentId?: string;
  onParticipate: Participate;
  onClose: () => void;
}) {
  const reasonId = useId();
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [category, setCategory] = useState('');
  const [sending, setSending] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');

  useEffect(() => { heading.current?.focus(); }, []);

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
        const target = commentId ? `/comments/${encodeURIComponent(commentId)}` : '';
        const result = await send<{ alreadyReported: boolean }>(`/api/posts/${encodeURIComponent(postId)}${target}/report`, 'POST', { reason });
        setConfirmation(result.alreadyReported ? 'You already sent a report.' : 'Report sent to moderators.');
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
    <section className="post-report" aria-labelledby={titleId}>
      <div className="post-report-heading">
        <h2 id={titleId} ref={heading} tabIndex={-1}>{commentId ? 'Report comment' : 'Report post'}</h2>
        <button className="icon-button" type="button" aria-label="Close report" onClick={onClose}>
          <X size={17} aria-hidden="true" />
        </button>
      </div>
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
    </section>
  );
}

export function PostPage({ post, community, actions, accountId, onBack, onUpdated, platform, onParticipate, refreshToken, reactions, impressionRef }: {
  post: Post;
  community: Community;
  actions: PostActions;
  accountId?: string;
  onBack: (event: MouseEvent<HTMLAnchorElement>) => void;
  onUpdated: (post: Post) => void;
  platform: boolean;
  onParticipate: Participate;
  refreshToken: number;
  reactions: OptimisticReactions;
  impressionRef?: RefCallback<HTMLDivElement>;
}) {
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [commentsReadRevision, setCommentsReadRevision] = useState(0);
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<Comment | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportComment, setReportComment] = useState<string | null>(null);
  const commentReportButton = useRef<HTMLButtonElement>(null);
  const options = useRef<HTMLDetailsElement>(null);
  const optionsButton = useRef<HTMLElement>(null);
  const commentInput = useRef<HTMLTextAreaElement>(null);
  const commentRevision = useRef(0);
  const [gifPickerOpen, setGifPickerOpen] = useState(false);
  const [selectedGif, setSelectedGif] = useState<{ gif: KlipyGif; query: string } | null>(null);
  const [appKey, setAppKey] = useState<string | null>();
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
  }, []);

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
      setGifSlugs([...new Set(result.flatMap(({ gifSlug }) => gifSlug && !findReactionGif(gifSlug) ? [gifSlug] : []))].join(','));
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
      if (selectedGif && appKey && !findReactionGif(selectedGif.gif.slug)) {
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

  function closeOptions() {
    if (options.current) options.current.open = false;
  }

  return (
    <article className="post-page">
      <header className="post-view-toolbar">
        <a className="post-view-back" href="/" onClick={onBack} aria-label="Back to feed">
          <ArrowLeft size={19} aria-hidden="true" /> Feed
        </a>
        <img className="post-view-brand" src="/memeify-cat.webp" width={32} height={32} alt="" />
        <details className="post-options" ref={options}
          onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) closeOptions(); }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || !event.currentTarget.open) return;
            event.preventDefault();
            closeOptions();
            optionsButton.current?.focus();
          }}>
          <summary ref={optionsButton} aria-label="Post options"><Ellipsis size={22} aria-hidden="true" /></summary>
          <div className="post-options-list">
            {post.kind !== 'text' && <a href={post.media.startsWith('/api/media/r2/') ? post.media + '?download=1' : post.media} download
              onClick={() => { closeOptions(); optionsButton.current?.focus(); }}>
              <Download size={17} aria-hidden="true" /> Download meme
            </a>}
            {platform && <button type="button" onClick={() => { closeOptions(); setReportOpen(true); }}>
              <Flag size={17} aria-hidden="true" /> Report post
            </button>}
          </div>
        </details>
      </header>
      <div data-post-impression={post.id} ref={impressionRef}>
        <div className="post-view-author">
          <PostAvatar id={post.authorAvatarId} />
          <div>
            <strong><AuthorName id={post.authorId} name={post.authorId ? `@${post.author}` : post.author} /></strong>
            <p><a href={communityPath(community.id)}>{community.name}</a> · {timeAgo(post.createdAt)}</p>
          </div>
        </div>
        <h1 className="post-page-title">{post.title}</h1>
        {post.body && <p className="post-caption">{post.body}</p>}
        <PostMedia post={post} detail />
        <PostToolbar post={post} actions={actions} />
      </div>
      {platform && reportOpen && <PostReport postId={post.id} onParticipate={onParticipate}
        onClose={() => { setReportOpen(false); optionsButton.current?.focus(); }} />}
      <section id="comments" className="discussion" aria-labelledby="comments-title">
        <h2 id="comments-title">Comments</h2>
        <form className="comment-form" onSubmit={submit}>
          {replyTo && <div className="reply-context">
            <span>Replying to <strong>{replyTo.author}</strong></span>
            <button type="button" className="text-button" onClick={() => setReplyTo(null)}>Cancel reply</button>
          </div>}
          <div className="comment-entry">
            <textarea ref={commentInput} value={draft} maxLength={700} rows={1} required={!selectedGif}
              aria-label={replyTo ? 'Reply' : 'Comment'} placeholder={replyTo ? 'Write a reply…' : 'Add a comment…'}
              onChange={(event) => setDraft(event.target.value)} />
            <button className="button comment-gif-toggle" type="button" aria-expanded={gifPickerOpen}
              aria-label={gifPickerOpen ? 'Close GIF picker' : 'Add GIF'}
              onClick={() => setGifPickerOpen(!gifPickerOpen)}>GIF</button>
          </div>
          {gifPickerOpen && <GifPicker appKey={appKey} customerId={customerId} onSelect={(gif, query) => {
            setSelectedGif({ gif, query });
            setGifPickerOpen(false);
          }} />}
          {selectedGif && <div className="gif-attachment">
            <img src={selectedGif.gif.preview} alt={selectedGif.gif.title} />
            <button type="button" className="button" onClick={() => setSelectedGif(null)}>Remove GIF</button>
          </div>}
          {(draft.trim() || selectedGif) && <button className="button button-accent comment-submit" type="submit" disabled={sending || comments === null}>
            {sending ? 'Posting…' : replyTo ? 'Post reply' : 'Post comment'}
          </button>}
          {error && <p className="form-error" role="alert">{error}</p>}
        </form>
        {loadingError && <p role="alert">{loadingError} <button type="button" className="text-button" onClick={() => { setLoadingError(''); setReload((old) => old + 1); }}>Retry</button></p>}
        {comments === null && !loadingError && <LoadingSkeleton label="Loading comments…">
          <ul className="comment-list skeleton-comments">
            {[0, 1].map(row => <li key={row}>
              <span className="post-avatar skeleton skeleton-avatar" />
              <div className="comment-content">
                <div className="skeleton-lines">
                  <span className="skeleton skeleton-line" />
                  <span className="skeleton skeleton-line" />
                  <span className="skeleton skeleton-line" />
                </div>
              </div>
            </li>)}
          </ul>
        </LoadingSkeleton>}
        {comments?.length === 0 && <p className="muted">Start the conversation.</p>}
        {likeError && <p className="form-error" role="alert">{likeError}</p>}
        {comments && comments.length > 0 && (
          <ul className="comment-list">
            {orderComments(comments).map((comment) => {
              const localGif = findReactionGif(comment.gifSlug);
              const gif = localGif ?? (comment.gifSlug ? commentGifs.get(klipySlugKey(comment.gifSlug)) : undefined);
              const likePath = `${url}/${comment.id}/like`;
              const confirmed = reactions.confirmedAfter(likePath, commentsReadRevision);
              const baseline = confirmed ? confirmed.value === true : Boolean(comment.liked);
              const liked = reactions.optimistic(likePath, baseline);
              const count = (confirmed?.count ?? comment.likes ?? 0) + Number(liked) - Number(baseline);
              return <li key={comment.id} id={`comment-${comment.id}`} className={comment.parentId ? 'comment-reply' : undefined}>
                {comment.removed ? <p className="muted">Comment removed by a moderator.</p> : <>
                <PostAvatar id={comment.authorAvatarId} />
                <div className="comment-content">
                  <div className="comment-byline">
                    <strong><AuthorName id={comment.authorId} name={comment.authorId ? `@${comment.author}` : comment.author} /></strong>
                    <time dateTime={new Date(comment.createdAt).toISOString()}>{timeAgo(comment.createdAt)}</time>
                  </div>
                  {comment.parentAuthor && <p className="comment-parent">In reply to {comment.parentAuthor}</p>}
                  {comment.body && <p>{comment.body}</p>}
                  {gif && <figure className="comment-gif">
                    <picture>
                      {localGif && <source media="(prefers-reduced-motion: reduce)" srcSet={gif.preview} />}
                      <img src={gif.image} alt={gif.title} loading="lazy" />
                    </picture>
                    {!localGif && <figcaption>Powered by KLIPY</figcaption>}
                  </figure>}
                  {comment.gifSlug && !gif && <p className="muted">GIF preview unavailable</p>}
                  <div className="comment-reply-action">
                    <button type="button" className="comment-action" aria-label={`Reply to ${comment.author}`} disabled={sending}
                      onClick={() => { setReplyTo(comment); commentInput.current?.focus(); }}>
                      <Reply size={16} aria-hidden="true" /> Reply
                    </button>
                    {platform && <button type="button" className="comment-action comment-like"
                      aria-label={`${liked ? 'Unlike comment' : 'Like comment'} (${count} ${count === 1 ? 'like' : 'likes'})`}
                      aria-pressed={liked} onClick={() => likeComment(likePath, baseline)}>
                      <Heart size={16} aria-hidden="true" />
                      <span>{count.toLocaleString()}</span>
                    </button>}
                    {platform && <button type="button" className="comment-action" aria-label={`Report comment by ${comment.author}`}
                      aria-expanded={reportComment === comment.id} onClick={event => {
                        commentReportButton.current = event.currentTarget;
                        setReportComment(reportComment === comment.id ? null : comment.id);
                      }}><Flag size={15} aria-hidden="true" /></button>}
                  </div>
                  {reportComment === comment.id && <PostReport postId={post.id} commentId={comment.id} onParticipate={onParticipate}
                    onClose={() => { setReportComment(null); commentReportButton.current?.focus(); }} />}
                </div>
                </>}
              </li>;
            })}
          </ul>
        )}
      </section>
    </article>
  );
}
