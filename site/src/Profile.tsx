import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, ChevronRight, FileText, Image, Play, Settings, Trophy } from 'lucide-react';
import { type Account, type Post, postPath, profilePath, request, timeAgo } from './community';
import { AccountSettings } from './Account';
import { ProfileAvatar } from './ProfileAvatar';
import { LoadingSkeleton } from './Skeleton';
import { FocusSettingsButton } from './FocusMode';
import './profile.css';

interface Profile {
  id: string;
  handle: string;
  avatarId: string;
  weeklyRank?: number | null;
  communityRemovals?: { id: string; title: string }[];
  videoUploads?: { id: string; title: string; status: 'queued' | 'processing' | 'failed' }[];
  stats: { posts: number; moxies: number; comments: number };
  posts: { id: string; title: string; kind: Post['kind']; preview: string | null; score: number }[];
  comments: { id: string; post: string; title: string; body: string; hasGif: boolean; createdAt: number }[];
}

const tabs = ['Posts', 'Comments'] as const;
type ProfileTab = typeof tabs[number];

function PostPreview({ post }: { post: Profile['posts'][number] }) {
  const [failed, setFailed] = useState(false);
  const video = post.kind === 'video';
  const Icon = video ? Play : post.kind === 'text' ? FileText : Image;
  return <span className="profile-post-preview" aria-hidden="true">
    {post.preview && !failed
      ? <img src={post.preview} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
      : <Icon size={23} />}
    {video && post.preview && !failed && <span className="profile-post-play"><Play size={13} fill="currentColor" /></span>}
  </span>;
}

export function AuthorName({ name, id }: { name: string; id?: string | null }) {
  return id ? <a className="author-link" href={profilePath(id)}>{name}</a> : name;
}

export function ProfilePage({ id, refreshToken, account, onAccount, onSignOut, onOpenFocus }: {
  id: string;
  refreshToken: number;
  account: Account | null;
  onAccount: (account: Account) => void;
  onSignOut: () => Promise<void>;
  onOpenFocus: () => void;
}) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [activeTab, setActiveTab] = useState<ProfileTab>('Posts');
  const [settingsOpen, setSettingsOpen] = useState(() => new URLSearchParams(location.search).get('settings') === '1');
  const tabId = useId();
  const settingsButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const owner = account?.id === id ? account : null;
  const isOwner = Boolean(owner);
  const processingVideos = isOwner && Boolean(profile?.videoUploads?.some(upload => upload.status !== 'failed'));

  useEffect(() => {
    const controller = new AbortController();
    request<Profile>(`/api/profiles/${encodeURIComponent(id)}`, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) { setProfile(data); setError(''); } })
      .catch((reason: Error) => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [id, isOwner, attempt, refreshToken]);

  useEffect(() => {
    if (!processingVideos || error) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') setAttempt(value => value + 1);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [processingVideos, error]);

  function toggleSettings(open: boolean) {
    const url = new URL(location.href);
    if (open) url.searchParams.set('settings', '1');
    else url.searchParams.delete('settings');
    history.replaceState(history.state, '', url);
    setSettingsOpen(open);
    window.scrollTo(0, 0);
    window.requestAnimationFrame(() => (open ? backButton : settingsButton).current?.focus({ preventScroll: true }));
  }

  function moveTab(event: KeyboardEvent<HTMLButtonElement>) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs[1] : activeTab === tabs[0] ? tabs[1] : tabs[0];
    setActiveTab(next);
    document.getElementById(`${tabId}-${next}`)?.focus();
  }

  if (owner && settingsOpen) return <main className="profile-page" id="feed">
    <div className="profile-toolbar">
      <button ref={backButton} className="profile-toolbar-button" type="button" onClick={() => toggleSettings(false)}>
        <ArrowLeft size={19} aria-hidden="true" /> Back to profile
      </button>
    </div>
    <AccountSettings key={owner.id} account={owner} onAccount={onAccount} onSignOut={onSignOut} />
  </main>;

  const handle = owner?.handle ?? profile?.handle;
  return <main className="profile-page" id="feed">
    <header className="profile-toolbar">
      <div className="profile-heading">
        <a className="profile-home" href="/" aria-label="Memeify home">
          <img src="/memeify-cat.webp" width={36} height={36} alt="" />
        </a>
        <span>{isOwner ? 'Your profile' : 'Profile'}</span>
      </div>
      {owner && <button ref={settingsButton} className="profile-toolbar-button" type="button" onClick={() => toggleSettings(true)}>
        <Settings size={19} aria-hidden="true" /> Settings
      </button>}
    </header>
    {isOwner && <FocusSettingsButton onClick={onOpenFocus} />}
    {error && <div className="empty" role="alert"><p>{error}</p>
      <button type="button" className="button" onClick={() => { setError(''); setAttempt((n) => n + 1); }}>Retry</button></div>}
    {!profile && !error && <LoadingSkeleton label="Loading profile…" className="skeleton-profile">
      <div className="profile-identity">
        <span className="skeleton skeleton-avatar" />
        <div className="profile-details">
          <div className="skeleton skeleton-title" />
          <div className="skeleton-profile-stats">
            <span className="skeleton skeleton-line" />
            <span className="skeleton skeleton-line" />
            <span className="skeleton skeleton-line" />
          </div>
        </div>
      </div>
      <div className="profile-tabs skeleton-profile-tabs">
        <span className="skeleton skeleton-line" />
        <span className="skeleton skeleton-line" />
      </div>
      <ul className="profile-posts">
        {[0, 1].map(row => <li className="skeleton-profile-row" key={row}>
          <span className="profile-post-preview skeleton" />
          <div className="skeleton-lines">
            <span className="skeleton skeleton-line" />
            <span className="skeleton skeleton-line" />
          </div>
        </li>)}
      </ul>
    </LoadingSkeleton>}
    {profile && <>
      <div className="profile-identity" data-enter>
        <ProfileAvatar id={profile.avatarId} />
        <div className="profile-details">
          <h1 title={handle}>@{handle}</h1>
          <dl className="profile-stats">
            <div><dt>Posts</dt><dd>{profile.stats.posts.toLocaleString()}</dd></div>
            <div><dt>Moxies</dt><dd>{profile.stats.moxies.toLocaleString()}</dd></div>
            <div><dt>Comments</dt><dd>{profile.stats.comments.toLocaleString()}</dd></div>
          </dl>
        </div>
      </div>
      {owner && <a className="profile-leaderboard" href="/leaderboard">
        <Trophy className="profile-trophy" size={22} aria-hidden="true" />
        <strong>Leaderboard</strong>
        {profile.weeklyRank != null && <span>#{profile.weeklyRank} this week</span>}
        <ChevronRight className="profile-leaderboard-arrow" size={19} aria-hidden="true" />
      </a>}
      {owner && Boolean(profile.communityRemovals?.length) && <details className="community-tools">
        <summary>Posts removed by a community</summary>
        <ul>{profile.communityRemovals?.map(post => <li key={post.id}><a href={postPath(post.id)}>{post.title}</a></li>)}</ul>
      </details>}
      <div className="profile-tabs" role="tablist" aria-label="Profile activity">
        {tabs.map(tab => <button key={tab} type="button" role="tab" id={`${tabId}-${tab}`}
          aria-controls={`${tabId}-panel-${tab}`} aria-selected={tab === activeTab} tabIndex={tab === activeTab ? 0 : -1}
          onClick={() => setActiveTab(tab)} onKeyDown={moveTab}>{tab}</button>)}
      </div>
      <div className="profile-panel" role="tabpanel" id={`${tabId}-panel-Posts`} aria-labelledby={`${tabId}-Posts`}
        tabIndex={0} hidden={activeTab !== 'Posts'}>
        {isOwner && activeTab === 'Posts' && Boolean(profile.videoUploads?.length) && <ul className="profile-posts" aria-label="Video uploads">
          {profile.videoUploads?.map(upload => <li key={upload.id} className="profile-post-label">
            <strong>{upload.title}</strong>
            <span>{upload.status === 'failed' ? 'Processing failed. Try uploading the video again.' : 'Processing video…'}</span>
          </li>)}
        </ul>}
        {activeTab === 'Posts' && (profile.posts.length === 0
          ? <p className="profile-empty">No public posts yet.</p>
          : <ul className="profile-posts">{profile.posts.map(post => <li key={post.id}>
            <a href={postPath(post.id)}>
              <PostPreview key={post.preview} post={post} />
              <span className="profile-post-label">
                <strong>{post.title}</strong>
                <span>{post.score.toLocaleString()} {post.score === 1 ? 'Moxie' : 'Moxies'}</span>
              </span>
            </a>
          </li>)}</ul>)}
      </div>
      <div className="profile-panel" role="tabpanel" id={`${tabId}-panel-Comments`} aria-labelledby={`${tabId}-Comments`}
        tabIndex={0} hidden={activeTab !== 'Comments'}>
        {activeTab === 'Comments' && (profile.comments.length === 0
          ? <p className="profile-empty">No public comments yet.</p>
          : <ul className="profile-comments">{profile.comments.map(comment => <li key={comment.id}>
            <a href={`${postPath(comment.post)}#comment-${comment.id}`}>
              <strong>{comment.title}</strong>
              <p>{comment.body || (comment.hasGif ? 'GIF reply' : '')}</p>
              <span>{timeAgo(comment.createdAt)}</span>
            </a>
          </li>)}</ul>)}
      </div>
    </>}
  </main>;
}
