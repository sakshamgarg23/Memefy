import { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { type Account, postPath, profilePath, request, timeAgo } from './community';
import { AccountSettings } from './Account';

interface Profile {
  id: string;
  handle: string;
  stats: { posts: number; moxies: number; comments: number };
  posts: { id: string; title: string; preview: string | null; alt: string; score: number }[];
  comments: { id: string; post: string; title: string; body: string; hasGif: boolean; createdAt: number }[];
}

const avatars = ['🐱', '🦝', '🐸', '🐙', '🦊', '🐢', '🐼', '🦆'];

export function AuthorName({ name, id }: { name: string; id?: string | null }) {
  return id ? <a className="author-link" href={profilePath(id)}>{name}</a> : name;
}

export function ProfilePage({ id, refreshToken, account, onAccount, onSignOut }: {
  id: string;
  refreshToken: number;
  account: Account | null;
  onAccount: (account: Account) => void;
  onSignOut: () => Promise<void>;
}) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    request<Profile>(`/api/profiles/${encodeURIComponent(id)}`, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) { setProfile(data); setError(''); } })
      .catch((reason: Error) => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [id, attempt, refreshToken]);

  const owner = account?.id === id ? account : null;
  const handle = owner?.handle ?? profile?.handle;

  return <main className="feed" id="feed">
    <a className="button back-to-feed" href="/"><ArrowLeft size={17} aria-hidden="true" /> Back to feed</a>
    {error && <div className="empty" role="alert"><p>{error}</p>
      <button type="button" className="button" onClick={() => { setError(''); setAttempt((n) => n + 1); }}>Retry</button></div>}
    {!profile && !error && <p className="empty" role="status">Loading profile…</p>}
    {profile && <>
      <header className="profile-header post">
        <div className="profile-identity">
          <span className="profile-avatar" aria-hidden="true">{avatars[parseInt(profile.id.slice(0, 4), 16) % avatars.length]}</span>
          <h1 className="post-page-title" title={handle}>{handle}</h1>
        </div>
        <dl className="profile-stats">
          <div><dt>Posts</dt><dd>{profile.stats.posts}</dd></div>
          <div><dt>Comments</dt><dd>{profile.stats.comments}</dd></div>
          <div><dt>Moxies</dt><dd>{profile.stats.moxies}</dd></div>
        </dl>
      </header>
      {owner && <AccountSettings key={owner.id} account={owner} onAccount={onAccount} onSignOut={onSignOut} />}
      <section className="post profile-section" aria-labelledby="profile-posts">
        <h2 id="profile-posts">Recent posts</h2>
        {profile.posts.length === 0 && <p className="muted">No public posts yet.</p>}
        <ul className="profile-list">{profile.posts.map((post) => <li key={post.id}>
          <a href={postPath(post.id)}>
            {post.preview && <img src={post.preview} alt="" loading="lazy" />}
            <span>{post.title}<small>{post.score} Moxies</small></span>
          </a>
        </li>)}</ul>
      </section>
      <section className="post profile-section" aria-labelledby="profile-comments">
        <h2 id="profile-comments">Recent comments</h2>
        {profile.comments.length === 0 && <p className="muted">No public comments yet.</p>}
        <ul className="comment-list">{profile.comments.map((comment) => <li key={comment.id}>
          <a href={`${postPath(comment.post)}#comment-${comment.id}`}>{comment.title}</a>
          <p>{comment.body || (comment.hasGif ? 'GIF reply' : '')}</p>
          <span>{timeAgo(comment.createdAt)}</span>
        </li>)}</ul>
      </section>
    </>}
  </main>;
}
