import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import {
  ArrowLeft, ArrowUpRight, Bookmark, CircleUserRound, Flame, House, LayoutGrid, Play, Plus, RefreshCw, Search, Shuffle, Sticker, Trophy, Video, X,
} from 'lucide-react';
import { ApiError, type Account, type Community, type Post, type Vote, communityPath, matchesSearch, postPath, profilePath, request, send, store, stored } from './community';
import { AccountDialog } from './Account';
import { clearNeonAccount, loadNeonAccount, neonAuth } from './neon-auth';
import { BrandLogo } from './BrandLogo';
import { DesktopHomeRail } from './DesktopHomeRail';
import { CommunityAppeal, CommunityHeader, CreateCommunityDialog, type CommunityOrder } from './Communities';
import { PostCard, PostPage, type PostActions } from './Post';
import { CommunityIcon } from './CommunityIcon';
import { ThemeToggle } from './ThemeToggle';
import { FocusMode } from './FocusMode';
import { ProfilePage } from './Profile';
import { ProfileAvatar } from './ProfileAvatar';
import { trendingScore } from './trending';
import { LoadingSkeleton, PostSkeleton } from './Skeleton';
import { useOptimisticReactions } from './useOptimisticReactions';
import { guestViews, syncHomeViews, useHomeImpressions } from './home-impressions';
import { pickSurprise, readSurpriseActivity, trackSurprise, type SurpriseActivity, type SurpriseSignal } from './surprise';
import './desktop-home.css';
import { discoveryBudget, useCurrentCallback, useUpcomingImages } from './feed-performance';
const NeonAccountDialog = lazy(() => import('./NeonAccount').then(module => ({ default: module.NeonAccountDialog })));
const Composer = lazy(() => import('./Composer').then(module => ({ default: module.Composer })));
const Leaderboard = lazy(() => import('./Leaderboard').then(module => ({ default: module.Leaderboard })));
const boardPath = () => /^\/leaderboard\/?$/.test(location.pathname);
const composerPath = '/create';
const isComposerPath = () => /^\/create\/?$/.test(location.pathname);
type PostReaction = 'vote' | 'bookmark';
const reactionPath = (id: string, reaction: PostReaction) => `/api/posts/${id}/${reaction}`;

type View = 'home' | 'trending' | 'joined' | 'videos' | 'saved' | 'leaderboard' | { community: string };
const NAV = [
  { id: 'home', title: 'Home', icon: House },
  { id: 'trending', title: 'Trending', icon: Flame },
  { id: 'videos', title: 'Videos', icon: Video },
  { id: 'saved', title: 'Saved', icon: Bookmark },
  { id: 'leaderboard', title: 'Leaderboard', icon: Trophy },
] as const;
const HOME_NAV = NAV.filter(({ id }) => id !== 'trending' && id !== 'videos');
const SAVE_KEY = 'memeify:saved';
interface FeedPage { communities: Community[]; posts: Post[]; nextCursor?: string | null; totalPosts?: number; clips?: Post[]; remainingIds?: string[] }

function linkedPost() {
  if (isComposerPath()) return null;
  const path = /^\/posts\/([a-z0-9-]{1,96})\/?$/.exec(location.pathname);
  if (path) return path[1];
  const params = new URLSearchParams(location.search);
  return params.get('post') ?? params.get('meme');
}

function linkedProfile() {
  return /^\/u\/([a-f0-9-]{36})\/?$/.exec(location.pathname)?.[1] ?? null;
}

function linkedFeed(): View {
  const community = /^\/c\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$/.exec(location.pathname)?.[1];
  if (community) return { community };
  if (/^\/joined\/?$/.test(location.pathname)) return 'joined';
  return boardPath() ? 'leaderboard' : 'home';
}

function linkedCommunityOrder(): CommunityOrder {
  return new URLSearchParams(location.search).get('sort') === 'top' ? 'top' : 'new';
}

export function App() {
  const [communities, setCommunities] = useState<Community[]>([]);
  const [posts, setPosts] = useState<Post[]>([]);
  const [view, setView] = useState<View>(linkedFeed);
  const [communityOrder, setCommunityOrder] = useState<CommunityOrder>(linkedCommunityOrder);
  const [membership, setMembership] = useState<{ accountId: string; ids: string[] } | null>(null);
  const [creatingCommunity, setCreatingCommunity] = useState(false);
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>(linkedPost);
  const [profileId, setProfileId] = useState(linkedProfile);
  const [composing, setComposing] = useState(isComposerPath);
  const composerTrigger = useRef<HTMLElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [platform, setPlatform] = useState(false);
  const [account, setAccount] = useState<Account | null>(null);
  const [accountReady, setAccountReady] = useState(false);
  const impressionRef = useHomeImpressions(accountReady, account?.id);
  const [signingIn, setSigningIn] = useState(false);
  const [guestProfileEntry, setGuestProfileEntry] = useState(false);
  const [focusSettingsOpen, setFocusSettingsOpen] = useState(false);
  const [authenticationAvailable, setAuthenticationAvailable] = useState(true);
  const [usesNeon, setUsesNeon] = useState(false);
  const [signInError, setSignInError] = useState('');
  const pendingParticipation = useRef<((account: Account) => void) | undefined>(undefined);
  const [mobile, setMobile] = useState(() => matchMedia('(max-width: 630px)').matches);
  const [mobileSearch, setMobileSearch] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const navigation = useRef<HTMLDialogElement>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [homeRemaining, setHomeRemaining] = useState<string[]>([]);
  const homeSentinel = useRef<HTMLDivElement>(null);
  const moreRequest = useRef<number | undefined>(undefined);
  const pageRequest = useRef<{ version: number; readRevision: number; controller: AbortController; promise: Promise<Partial<FeedPage> & { posts: Post[] }> } | null>(null);
  const preparedPage = useRef<{ version: number; readRevision: number; time: number; page: Partial<FeedPage> & { posts: Post[] } } | null>(null);
  const resumeFeed = useRef(false);
  const feedScroll = useRef(0);
  const savedFeedKey = useRef('');
  const feedActor = useRef(account?.id);
  const [feedTotal, setFeedTotal] = useState<{ query: string; accountId?: string; count: number } | null>(null);
  const [moreLoading, setMoreLoading] = useState(false);
  const [moreError, setMoreError] = useState('');
  const [remoteClips, setRemoteClips] = useState<Post[]>([]);
  const [linked, setLinked] = useState<Post | null>(null);
  const [linkError, setLinkError] = useState('');
  const [queryText, setQueryText] = useState('');
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const [feedback, setFeedback] = useState('');
  const [shareUrl, setShareUrl] = useState('');
  const [saved] = useState(() => {
    const value = stored<unknown>(SAVE_KEY, []);
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  });
  const reactions = useOptimisticReactions(account?.id);
  const search = useRef<HTMLInputElement>(null);
  const membershipRevision = useRef(0);
  const joined = membership && membership.accountId === account?.id ? membership.ids : [];
  const visited = useRef(new Set<string>());
  const shareLanding = useRef(new URLSearchParams(location.search).get('from') === 'share' ? linkedPost() : null);
  const surpriseActivity = useRef(new Map<string, SurpriseActivity>());
  const byId = new Map(communities.map((community) => [community.id, community]));
  const activeCommunityId = typeof view === 'object' ? view.community : undefined;
  const activeCommunity = activeCommunityId ? byId.get(activeCommunityId) : undefined;
  const onPostList = !openId && !profileId && view !== 'leaderboard';
  const discoveryFeed = onPostList && (view === 'home' || view === 'trending' || view === 'joined');
  const desktopHome = !mobile && !composing && discoveryFeed;
  const searchOpen = onPostList && mobileSearch;
  const openPost = linked?.id === openId ? linked : posts.find((post) => post.id === openId);
  const openCommunity = openPost && byId.get(openPost.community);
  const clips = platform ? remoteClips : posts.filter((post) => post.kind === 'video').slice(0, 3);
  const now = Date.now();
  const visible = platform ? posts.filter(post => (!activeCommunityId || post.community === activeCommunityId)
    && (view !== 'saved' || post.saved) && (view !== 'joined' || joined.includes(post.community))) : posts
    .filter((post) => {
      if (activeCommunityId && post.community !== activeCommunityId) return false;
      if (view === 'joined') return false;
      if (view === 'videos' && post.kind !== 'video') return false;
      if (view === 'saved' && !saved.includes(post.id)) return false;
      if (view === 'trending' && trendingScore(post, now) <= 0) return false;
      return matchesSearch(post, byId.get(post.community)?.name ?? '', query);
    })
    .sort((first, second) => (activeCommunityId && communityOrder === 'new' ? 0 : view === 'trending' ? trendingScore(second, now) - trendingScore(first, now)
      : second.score - first.score) || second.createdAt - first.createdAt || second.id.localeCompare(first.id));

  const filters = new URLSearchParams({ order: activeCommunityId ? communityOrder : view === 'trending' ? 'trending' : 'top' });
  if (typeof view === 'object') filters.set('category', view.community);
  if (view === 'videos') filters.set('kind', 'video');
  if (view === 'saved') filters.set('saved', '1');
  if (view === 'joined') filters.set('joined', '1');
  if (queryText) filters.set('q', queryText);
  const feedQuery = filters.toString();
  const personalizedHome = view === 'home' && !queryText;
  useUpcomingImages(posts, onPostList && !loading);
  const canLoadMore = Boolean(cursor || homeRemaining.length);
  const totalPosts = feedTotal?.query === feedQuery && feedTotal.accountId === account?.id ? feedTotal.count : undefined;
  // Saved entries stay in the loaded page until the next fetch, so adjust the snapshot for removals.
  const shownPosts = totalPosts === undefined ? (loading || loadError ? undefined : visible.length)
    : view === 'saved' ? Math.max(visible.length, totalPosts - (posts.length - visible.length)) : totalPosts;
  const loadVersion = useRef(0);
  useLayoutEffect(() => {
    if (feedActor.current === account?.id) return;
    feedActor.current = account?.id;
    loadVersion.current++;
    pageRequest.current?.controller.abort();
    pageRequest.current = null;
    preparedPage.current = null;
    resumeFeed.current = false;
    savedFeedKey.current = '';
    setPosts([]);
    setLinked(null);
    setRemoteClips([]);
    setCursor(null);
    setHomeRemaining([]);
    setLoading(true);
  }, [account?.id]);
  const savedSearch = useRef<string | null>(null);

  useEffect(() => {
    const accountId = account?.id;
    if (!accountId) return;
    const revision = membershipRevision.current;
    const controller = new AbortController();
    request<{ joined: string[] }>('/api/account/communities', { signal: controller.signal })
      .then(data => {
        if (!controller.signal.aborted && revision === membershipRevision.current) setMembership({ accountId, ids: data.joined });
      }).catch(() => {});
    return () => controller.abort();
  }, [account?.id]);

  useEffect(() => {
    const community = !composing && (openPost?.community ?? (onPostList ? activeCommunityId : undefined));
    if (!community) return;
    const shared = Boolean(openPost && shareLanding.current === openPost.id);
    const key = new Date().toISOString().slice(0, 10) + ':' + community + ':' + (shared ? 'shared' : 'visit');
    if (visited.current.has(key)) return;
    visited.current.add(key);
    void send('/api/communities/visit', 'POST', openPost ? { post: openPost.id, shared } : { community })
      .catch(() => visited.current.delete(key));
  }, [activeCommunityId, composing, onPostList, openPost?.id, openPost?.community]);

  useLayoutEffect(() => {
    savedSearch.current = view === 'saved' && onPostList ? queryText : null;
  }, [view, onPostList, queryText]);

  function withRecentReactions(post: Post, since: number) {
    const vote = reactions.confirmedAfter(reactionPath(post.id, 'vote'), since);
    const bookmark = reactions.confirmedAfter(reactionPath(post.id, 'bookmark'), since);
    if (!vote && !bookmark) return post;
    return {
      ...post,
      vote: (vote?.value ?? post.vote) as Vote,
      score: vote?.count ?? post.score,
      saved: bookmark ? bookmark.value === true : post.saved,
    };
  }

  useEffect(() => {
    const media = matchMedia('(max-width: 630px)');
    const sync = () => { setMobile(media.matches); setMenuOpen(false); };
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    const panel = navigation.current;
    if (!panel) return;
    panel.close();
    if (!mobile) panel.open = true;
    else if (menuOpen) panel.showModal();
  }, [mobile, menuOpen]);

  function closeMenu() {
    if (mobile) navigation.current?.close();
    setMenuOpen(false);
  }

  useEffect(() => {
    const timer = window.setTimeout(() => setQueryText(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const controller = new AbortController();
    request<{ account: Account | null; authenticationAvailable?: boolean; authenticationProvider?: string }>('/api/account', { signal: controller.signal })
      .then(async (data) => {
        if (controller.signal.aborted) return;
        const available = data.authenticationAvailable !== false;
        const neon = data.authenticationProvider === 'neon';
        setAccount(data.account);
        setUsesNeon(neon);
        setAuthenticationAvailable(available);
        if (available) setPlatform(true);
        if (neon) {
          const callback = new URL(location.href).searchParams.get('auth') === 'google';
          try {
            const restored = data.account ?? await loadNeonAccount(false, true);
            if (controller.signal.aborted) return;
            setAccount(restored);
            if (callback && !restored) {
              setSignInError('Google sign-in didn’t finish. Try again or use email.');
              setSigningIn(true);
            }
          } catch (error) {
            if (callback && !controller.signal.aborted) {
              setSignInError(error instanceof Error ? error.message : 'Google sign-in could not be completed.');
              setSigningIn(true);
            }
          } finally {
            if (callback && !controller.signal.aborted) {
              const url = new URL(location.href);
              for (const key of ['auth', 'failed', 'error', 'error_description', 'neon_auth_session_verifier']) url.searchParams.delete(key);
              history.replaceState(history.state, '', url);
            }
          }
        }
      })
      .catch(() => {})
      .finally(() => { if (!controller.signal.aborted) setAccountReady(true); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const onPopState = () => {
      const editing = isComposerPath();
      setComposing(editing);
      setOpenId(linkedPost()); setProfileId(linkedProfile()); setLinkError('');
      setView(previous => {
        const next = linkedFeed();
        if (next !== 'home') return next;
        if (linkedPost() || linkedProfile() || editing) return previous;
        return previous === 'leaderboard' || previous === 'joined' || typeof previous === 'object' ? 'home' : previous;
      });
      setCommunityOrder(linkedCommunityOrder());
      if (!editing && composerTrigger.current) {
        const trigger = composerTrigger.current;
        composerTrigger.current = null;
        window.requestAnimationFrame(() => { if (trigger.isConnected) trigger.focus({ preventScroll: true }); });
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (composing || !openPost) return;
    const path = postPath(openPost.id);
    if (location.pathname !== path) history.replaceState(history.state, '', path + location.hash);
    const previousTitle = document.title;
    document.title = `${openPost.title} · Moxio`;
    if (location.hash === '#comments') document.getElementById('comments')?.scrollIntoView();
    return () => { document.title = previousTitle; };
  }, [composing, openPost?.id, openPost?.title]);

  useEffect(() => {
    const key = `${feedQuery}:${account?.id ?? 'guest'}:${reload}`;
    if (resumeFeed.current && !openId && savedFeedKey.current === key) {
      resumeFeed.current = false;
      window.requestAnimationFrame(() => window.scrollTo(0, feedScroll.current));
      const controller = new AbortController();
      void send<{ ids: string[] }>('/api/home/visibility', 'POST', { ids: posts.map(post => post.id).slice(0, 240) }, controller.signal)
        .then(({ ids }) => {
          if (controller.signal.aborted) return;
          const eligible = new Set(ids);
          setPosts(current => current.filter(post => eligible.has(post.id)));
        }).catch(error => {
          if (!controller.signal.aborted) {
            setPosts([]);
            setLoadError((error as Error).message);
          }
        });
      return () => controller.abort();
    }
    if (!openId) resumeFeed.current = false;
    loadVersion.current++;
    if (openId || (personalizedHome && !accountReady)) return;
    const controller = new AbortController();
    const readRevision = reactions.readRevision();
    setLoading(true);
    setCursor(null);
    setHomeRemaining([]);
    setMoreLoading(false);
    setMoreError('');
    setLoadError('');
    const regularFeed = () => request<FeedPage>(`/api/posts?${feedQuery}`, { signal: controller.signal });
    async function readFeed() {
      if (!personalizedHome) return regularFeed();
      await syncHomeViews(account?.id).catch(() => {});
      try {
        return await send<FeedPage>('/api/home', 'POST', account ? {} : { guestViews: guestViews() }, controller.signal);
      } catch (error) {
        if (error instanceof ApiError && (error.status === 404 || error.status === 405)) return regularFeed();
        throw error;
      }
    }
    readFeed()
      .then((data) => {
        if (controller.signal.aborted) return;
        setCommunities(data.communities);
        setFeedTotal(data.totalPosts === undefined ? null : { query: feedQuery, accountId: account?.id, count: data.totalPosts });
        setPosts(previous => {
          const page = data.posts.map(post => withRecentReactions(post, readRevision));
          if (view !== 'saved') return page;
          // A request from before a save was confirmed may omit that post.
          const returned = new Set(page.map(post => post.id));
          const recent = previous.filter(post => !returned.has(post.id) &&
            reactions.confirmedAfter(reactionPath(post.id, 'bookmark'), readRevision)?.value === true &&
            matchesSearch(post, byId.get(post.community)?.name ?? '', queryText));
          return [...recent, ...page];
        });
        setCursor(data.nextCursor ?? null);
        setHomeRemaining(data.remainingIds ?? []);
        setRemoteClips((data.clips ?? []).map(post => withRecentReactions(post, readRevision)));
        if (data.nextCursor !== undefined || data.remainingIds !== undefined) setPlatform(true);
      })
      .catch((error: Error) => { if (!controller.signal.aborted) setLoadError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => {
      controller.abort();
      pageRequest.current?.controller.abort();
      pageRequest.current = null;
      preparedPage.current = null;
    };
  }, [reload, feedQuery, personalizedHome, accountReady, account?.id, openId]);

  useEffect(() => {
    if (!openId) return;
    const controller = new AbortController();
    const readRevision = reactions.readRevision();
    setLinkError('');
    request<Post & { communities: Community[] }>(`/api/posts/${encodeURIComponent(openId)}`, { signal: controller.signal })
      .then(({ communities: categories, ...post }) => {
        if (controller.signal.aborted) return;
        setCommunities(categories);
        setLinked(withRecentReactions(post, readRevision));
      })
      .catch((error: Error) => { if (!controller.signal.aborted) setLinkError(error.message); });
    return () => controller.abort();
  }, [openId, platform, account?.id, reload]);

  async function loadMore(prepare = false) {
    const version = loadVersion.current;
    if (!canLoadMore || (!prepare && moreRequest.current === version)) return;
    if (prepare && preparedPage.current?.version === version) return;
    if (!prepare) moreRequest.current = version;
    const readRevision = reactions.readRevision();
    if (!prepare) { setMoreLoading(true); setMoreError(''); }
    try {
      const ids = homeRemaining.slice(0, 20);
      let buffered = preparedPage.current;
      // A short-lived, account-scoped memory buffer avoids displaying stale moderation state.
      if (buffered && Date.now() - buffered.time > 10_000) buffered = null;
      if (!buffered && pageRequest.current?.version !== version) {
        const controller = new AbortController();
        const promise = ids.length
          ? send<{ posts: Post[] }>('/api/home/page', 'POST', { ids }, controller.signal)
          : request<FeedPage>(`/api/posts?${feedQuery}&cursor=${encodeURIComponent(cursor!)}`, { signal: controller.signal });
        pageRequest.current = { version, readRevision, controller, promise };
      }
      const pageReadRevision = buffered?.readRevision ?? pageRequest.current!.readRevision;
      const page = buffered?.page ?? await pageRequest.current!.promise;
      if (loadVersion.current !== version) return;
      if (prepare) {
        preparedPage.current = { version, readRevision: pageReadRevision, time: Date.now(), page };
        return;
      }
      preparedPage.current = null;
      setPosts((previous) => [...previous, ...page.posts.filter((post) => !previous.some((item) => item.id === post.id))
        .map(post => withRecentReactions(post, pageReadRevision))]);
      if (ids.length) setHomeRemaining(homeRemaining.slice(ids.length));
      else setCursor(page.nextCursor ?? null);
    } catch (reason) {
      if (!prepare && loadVersion.current === version && (reason as Error).name !== 'AbortError') setMoreError((reason as Error).message);
    } finally {
      if (pageRequest.current?.version === version) pageRequest.current = null;
      if (!prepare) {
        if (moreRequest.current === version) moreRequest.current = undefined;
        if (loadVersion.current === version) setMoreLoading(false);
      }
    }
  }

  useEffect(() => {
    const sentinel = homeSentinel.current;
    if (!sentinel || !canLoadMore || !onPostList || loading || moreLoading || moreError || !('IntersectionObserver' in window)) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void loadMore();
    }, { rootMargin: discoveryBudget().posts ? '400px' : '0px' });
    observer.observe(sentinel);
    const cards = document.querySelectorAll('[data-feed-post]');
    const trigger = cards[Math.max(0, cards.length - 7)];
    const predictive = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting) && discoveryBudget().posts) void loadMore(true);
    }, { rootMargin: '100px' });
    if (trigger) predictive.observe(trigger);
    return () => { observer.disconnect(); predictive.disconnect(); };
  }, [homeRemaining, cursor, loading, moreLoading, moreError, onPostList]);


  useEffect(() => {
    function heartbeat() {
      if (document.visibilityState === 'visible') {
        void send('/api/presence', 'POST', { automated: navigator.webdriver === true }).catch(() => {});
      }
    }
    heartbeat();
    const timer = window.setInterval(heartbeat, 25_000);
    document.addEventListener('visibilitychange', heartbeat);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', heartbeat);
    };
  }, []);

  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || document.querySelector('dialog:modal')) return;
      if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable]')) return;
      event.preventDefault();
      search.current?.focus();
    }
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, []);

  function changeView(next: View) {
    closeMenu();
    setMobileSearch(false);
    if (next === 'leaderboard' || next === 'joined' || typeof next === 'object') {
      const path = typeof next === 'object' ? communityPath(next.community) : '/' + next;
      if (location.pathname !== path) {
        history.pushState(null, '', path);
        setCommunityOrder('new');
      }
      setOpenId(null); setProfileId(null); setLinked(null);
    } else if (openId || profileId || linkedFeed() !== 'home') showFeed();
    setView(next);
    setQuery('');
    setQueryText('');
    window.scrollTo({ top: 0 });
  }

  function openMobileSearch() {
    flushSync(() => {
      if (!onPostList || view !== 'home') changeView('home');
      setMobileSearch(true);
    });
    search.current?.scrollIntoView({ block: 'nearest' });
    search.current?.focus({ preventScroll: true });
  }

  function changeCommunity(id: string) {
    changeView({ community: id });
  }

  function changeCommunityOrder(order: CommunityOrder) {
    const url = new URL(location.href);
    url.searchParams.set('sort', order);
    history.replaceState(history.state, '', url);
    setCommunityOrder(order);
  }

  async function changeMembership(id: string, membership: boolean) {
    async function update(actor: Account) {
      const result = await send<{ joined: boolean }>('/api/communities/' + id + '/membership', 'PUT', { joined: membership });
      updateJoinedMembership(actor.id, id, result.joined);
    }
    if (canParticipate(actor => { void update(actor).catch(error => setFeedback(error.message)); }) && account) await update(account);
  }

  function updateJoinedMembership(accountId: string, id: string, added: boolean) {
    membershipRevision.current++;
    setMembership(current => {
      const ids = current?.accountId === accountId ? current.ids : [];
      return { accountId, ids: added ? [...new Set([...ids, id])] : ids.filter(item => item !== id) };
    });
  }

  function openCommunityCreator() {
    closeMenu();
    function open(actor: Account) {
      if (actor.verified) setCreatingCommunity(true);
      else {
        showProfile(actor, true);
        setFeedback('Verify your email to create a community.');
      }
    }
    if (canParticipate(open) && account) open(account);
  }

  function refresh() {
    if (personalizedHome && onPostList) window.scrollTo({ top: 0 });
    setLoadError('');
    setLoading(true);
    setReload((previous) => previous + 1);
  }

  function showFeed() {
    history.pushState(null, '', '/');
    setOpenId(null);
    setProfileId(null);
    setLinked(null);
    window.scrollTo(0, 0);
  }

  function showPost(event: MouseEvent<HTMLAnchorElement>, post: Post) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    rememberPost(post, 'opened');
    openPostPage(post, event.currentTarget.href);
  }

  function backToFeed(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (history.state?.fromFeed) history.back();
    else showFeed();
  }

  function openPostPage(post: Post, path = postPath(post.id), replaceComposer = false) {
    if (onPostList && personalizedHome) {
      feedScroll.current = window.scrollY;
      savedFeedKey.current = `${feedQuery}:${account?.id ?? 'guest'}:${reload}`;
      resumeFeed.current = true;
    }
    document.querySelectorAll('video').forEach((video) => video.pause());
    if (replaceComposer) history.replaceState({ fromFeed: Boolean(history.state?.fromComposerEntry) }, '', path);
    else history.pushState({ fromFeed: true }, '', path);
    setComposing(false);
    setProfileId(null);
    setOpenId(post.id);
    setLinked(post);
    setLinkError('');
    window.scrollTo(0, 0);
  }

  function readActivity(accountId = account?.id) {
    const key = 'memeify:surprise:v1:' + (accountId ?? 'guest');
    let activity = surpriseActivity.current.get(key);
    if (!activity) {
      activity = readSurpriseActivity(stored<unknown>(key, []));
      surpriseActivity.current.set(key, activity);
    }
    return { key, activity };
  }

  function rememberPost(post: Post, signal: SurpriseSignal, active = true, accountId = account?.id) {
    const { key, activity } = readActivity(accountId);
    const updated = trackSurprise(activity, post, signal, Date.now(), active);
    surpriseActivity.current.set(key, updated);
    store(key, updated);
  }

  function surpriseMe() {
    const { activity } = readActivity();
    const candidates = visible.filter(post => byId.has(post.community));
    const onScreen = new Set<string>();
    for (const card of document.querySelectorAll<HTMLElement>('[data-feed-post]')) {
      const rect = card.getBoundingClientRect();
      if (rect.top < window.innerHeight && rect.bottom > 0) onScreen.add(card.dataset.feedPost!);
    }
    const post = pickSurprise(candidates, activity, Date.now(), { accountId: account?.id, onScreen, joined });
    if (!post) return;
    rememberPost(post, 'picked');
    openPostPage(post);
    window.requestAnimationFrame(() => document.getElementById('feed')?.focus({ preventScroll: true }));
  }

  function updatePost(post: Post) {
    setLinked((previous) => previous?.id === post.id ? post : previous);
    if (platform) {
      setPosts((previous) => previous.map((item) => item.id === post.id ? post : item));
      return;
    }
    setPosts((previous) => [post, ...previous.filter((current) => current.id !== post.id)]
      .sort((first, second) => second.createdAt - first.createdAt));
  }

  function updatePostFields(id: string, fields: Partial<Pick<Post, 'score' | 'vote' | 'saved' | 'commentCount'>>, savedPost?: Post) {
    const patch = (post: Post) => post.id === id ? { ...post, ...fields } : post;
    const search = savedSearch.current;
    setLinked(previous => previous ? patch(previous) : null);
    setPosts(previous => {
      const updated = previous.map(patch);
      if (savedPost && fields.saved && search != null && !previous.some(post => post.id === id) &&
        matchesSearch(savedPost, byId.get(savedPost.community)?.name ?? '', search)) {
        updated.unshift(patch(withRecentReactions(savedPost, 0)));
      }
      return updated;
    });
    setRemoteClips(previous => previous.map(patch));
  }

  function addPost(post: Post) {
    updatePost(post);
    composerTrigger.current = null;
    setFeedback('Post published.');
    openPostPage(post, postPath(post.id), true);
  }

  function canParticipate(resume?: (account: Account) => void, expired = false) {
    if (account && !expired) return true;
    if (expired) setAccount(null);
    pendingParticipation.current = resume;
    setGuestProfileEntry(false);
    setSigningIn(true);
    return false;
  }

  function dismissSignIn() {
    pendingParticipation.current = undefined;
    setSignInError('');
    setGuestProfileEntry(false);
    setSigningIn(false);
  }

  function completeSignIn(next: Account) {
    const resume = pendingParticipation.current;
    setAccount(next);
    dismissSignIn();
    resume?.(next);
  }

  function updateAccount(next: Account) {
    const renameAuthor = (post: Post) => post.authorId === next.id ? { ...post, author: next.handle } : post;
    setAccount(next);
    setPosts((items) => items.map(renameAuthor));
    setRemoteClips((items) => items.map(renameAuthor));
  }

  function createPost() {
    const trigger = document.activeElement;
    function openComposer() {
      closeMenu();
      setFeedback('');
      setShareUrl('');
      if (trigger instanceof HTMLElement) composerTrigger.current = trigger;
      const query = activeCommunityId ? '?' + new URLSearchParams({ community: activeCommunityId }) : '';
      history.pushState({ fromComposerEntry: true }, '', composerPath + query);
      setComposing(true);
      window.scrollTo(0, 0);
    }
    if (canParticipate(openComposer)) openComposer();
  }

  function closeComposer() {
    if (history.state?.fromComposerEntry) {
      history.back();
    } else {
      history.replaceState(null, '', '/');
      setComposing(false);
      window.scrollTo(0, 0);
    }
  }

  async function signOut() {
    try {
      if (usesNeon) {
        const { signedOut } = await send<{ signedOut: boolean }>('/api/account/google/logout', 'POST', {});
        if (!signedOut) {
          const { error } = await neonAuth().signOut();
          if (error) throw new Error(error.message ?? 'Could not sign out.');
        }
        clearNeonAccount();
      } else await send('/api/account/logout', 'POST', {});
      setAccount(null);
      setLinked(null);
      setPosts([]);
      changeView('home');
    } catch (error) { setFeedback((error as Error).message); }
  }

  function togglePostReaction(post: Post, reaction: PostReaction) {
    if (account && !account.verified) { openAccount(); return; }
    const path = reactionPath(post.id, reaction);
    const baseline = reaction === 'vote' ? post.vote : Boolean(post.saved);
    const current = reactions.optimistic(path, baseline);
    const desired = reaction === 'vote' ? (current === 1 ? 0 : 1) : !current;

    function enqueue(actor: Account, value: Vote | boolean, settled?: Vote | boolean) {
      if (!actor.verified) {
        setFeedback('Verify your email on your profile to give Moxies and save posts.');
        return;
      }
      reactions.enqueue({
        path, accountId: actor.id, baseline: settled, desired: value,
        write: async (next, signal) => {
          const result = await send<Post>(path, 'PUT', reaction === 'vote' ? { value: next } : { saved: next }, signal);
          return reaction === 'vote' ? { value: result.vote, count: result.score } : { value: Boolean(result.saved) };
        },
        onConfirmed: result => {
          if (reaction === 'vote') updatePostFields(post.id, { vote: result.value as Vote, score: result.count ?? post.score });
          else updatePostFields(post.id, { saved: result.value === true }, post);
          rememberPost(post, reaction === 'vote' ? 'liked' : 'saved',
            reaction === 'vote' ? result.value === 1 : result.value === true, actor.id);
        },
        onError: (error, intended) => {
          if (error instanceof ApiError && error.status === 401) canParticipate(next => enqueue(next, intended), true);
          else setFeedback((error as Error).message);
        },
      });
    }

    if (canParticipate(next => enqueue(next, desired)) && account) enqueue(account, desired, baseline);
  }

  async function share(post: Post) {
    const url = new URL(postPath(post.id) + '?from=share', location.origin).href;
    setShareUrl('');
    try {
      await navigator.clipboard.writeText(url);
      setFeedback('Post link copied.');
    } catch {
      setShareUrl(url);
      setFeedback('Copy the post link.');
    }
  }

  function actions(post: Post): PostActions {
    const vote = reactions.optimistic(reactionPath(post.id, 'vote'), post.vote);
    const savedPost = platform ? Boolean(post.saved) : saved.includes(post.id);
    return {
      vote,
      score: post.score + vote - post.vote,
      saved: reactions.optimistic(reactionPath(post.id, 'bookmark'), savedPost),
      onVote: () => stableReaction(post, 'vote'),
      onSave: () => stableReaction(post, 'bookmark'),
      onShare: stableShare,
    };
  }
  const stableReaction = useCurrentCallback(togglePostReaction);
  const stableShare = useCurrentCallback((post: Post) => { void share(post); });
  const stableOpen = useCurrentCallback(showPost);
  const stableCommunity = useCurrentCallback(changeCommunity);

  const title = activeCommunity?.name ?? (view === 'joined' ? 'Joined communities' : view === 'trending' ? 'Trending' : view === 'videos' ? 'Video memes' : view === 'saved' ? 'Saved posts' : 'The meme feed.');
  const showFeedSkeleton = loading && !visible.length && !loadError;
  const description = activeCommunity?.description ?? (view === 'videos' ? 'Clips from every community.'
    : view === 'trending' ? 'Recent memes ranked by Moxies, comments, and freshness.'
    : view === 'saved' ? 'Find the memes you saved.' : 'Find a community or post a meme of your own.');

  function openAccount() {
    closeMenu();
    if (account) showProfile(account);
    else {
      canParticipate(mobile ? showProfile : undefined);
      setGuestProfileEntry(true);
    }
  }

  function openFocusSettings() {
    dismissSignIn();
    setFocusSettingsOpen(true);
  }

  function showProfile(owner: Account, settings = false) {
    if (profileId !== owner.id) history.pushState(null, '', profilePath(owner.id) + (settings ? '?settings=1' : ''));
    setOpenId(null);
    setLinked(null);
    setProfileId(owner.id);
    window.scrollTo({ top: 0 });
  }

  const mobileNavigation = [
    { label: 'Home', Icon: House, current: !profileId && view !== 'saved' && view !== 'leaderboard' && !searchOpen, action: () => changeView('home') },
    { label: 'Search', Icon: Search, current: searchOpen, action: openMobileSearch },
    { label: 'Post', Icon: Plus, current: false, action: createPost, disabled: communities.length === 0 },
    { label: 'Saved', Icon: Bookmark, current: !profileId && view === 'saved', action: () => changeView('saved') },
    { label: 'Profile', Icon: CircleUserRound, current: Boolean(profileId && profileId === account?.id), action: openAccount },
  ];
  const accountControl = <button className={desktopHome && account ? 'button home-account-button' : 'button account-button'}
    type="button" onClick={openAccount} aria-label={desktopHome && account ? 'Account' : undefined}
    aria-current={profileId && profileId === account?.id ? 'page' : undefined}>
    {desktopHome && account ? (account.avatarId ? <ProfileAvatar id={account.avatarId} /> : <CircleUserRound size={24} aria-hidden="true" />)
      : account ? 'Account' : 'Sign in'}
  </button>;

  return (
    <>
      <div hidden={composing} className={desktopHome ? 'desktop-home' : undefined}>
      {(!mobile || (!profileId && !openId)) && <header className="site-header">
        <div className="header-inner">
          <button type="button" className="brand" aria-label="Moxio home" onClick={() => changeView('home')}>
            <BrandLogo />
          </button>
          <form className={`search-box${searchOpen ? ' search-box-open' : ''}`} role="search" onSubmit={(event) => {
            event.preventDefault();
            if (openId || profileId || boardPath()) { showFeed(); setView('home'); }
            setQueryText(query.trim());
          }}>
            <Search size={19} aria-hidden="true" />
            <input ref={search} aria-label="Search posts" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search memes…" />
            {query
              ? <button type="button" aria-label="Clear search" onClick={() => { setQuery(''); search.current?.focus(); }}><X size={17} aria-hidden="true" /></button>
              : <kbd aria-hidden="true">/</kbd>}
          </form>
          {mobile ? <button className="mobile-leaderboard" type="button" aria-label="Leaderboard"
            aria-current={view === 'leaderboard' && !profileId && !openId ? 'page' : undefined}
            onClick={() => changeView('leaderboard')}><Trophy size={25} aria-hidden="true" /></button>
            : <div className="header-actions">
            <ThemeToggle />
            {!desktopHome && accountControl}
            <button type="button" className="button button-accent new-post" aria-label="Create post" disabled={communities.length === 0}
              onClick={createPost}><Plus size={19} aria-hidden="true" /> <span>Create post</span></button>
            {desktopHome && accountControl}
          </div>}
        </div>
      </header>}

      <div className="layout">
        <aside className="sidebar">
          <dialog ref={navigation} id="site-navigation" className="navigation-panel" aria-label={mobile ? 'Browse and settings' : undefined}
            onCancel={(event) => { event.preventDefault(); closeMenu(); }}
            onClick={(event) => { if (mobile && event.target === event.currentTarget) {
              const bounds = event.currentTarget.getBoundingClientRect();
              if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closeMenu();
            } }}>
          {mobile && (
            <div className="mobile-menu-heading"><h2>Browse</h2><button className="icon-button" type="button" aria-label="Close menu" onClick={closeMenu}><X size={22} aria-hidden="true" /></button></div>
          )}
          <nav aria-label="Browse Moxio">
            <div className="nav-group">
              {!mobile && (desktopHome ? HOME_NAV : NAV).map(({ id, title: name, icon: Icon }) => (
                <button type="button" key={id} aria-current={!profileId && (view === id || (desktopHome && id === 'home')) ? 'page' : undefined}
                  onClick={() => changeView(id)}>
                  <Icon size={19} aria-hidden="true" /> {name}
                </button>
              ))}
              {desktopHome && <button type="button" onClick={() => changeView('videos')}>
                <Video size={19} aria-hidden="true" /> Videos
              </button>}
            </div>
            {(platform || communities.length > 0) && (
              <div className="nav-group community-nav">
                <h2>Communities</h2>
                {platform && <button type="button" onClick={openCommunityCreator}>
                  <Plus size={19} aria-hidden="true" /> Create community
                </button>}
                {communities.map((community) => (
                  <button type="button" key={community.id} aria-current={!profileId && activeCommunity?.id === community.id ? 'page' : undefined} onClick={() => changeCommunity(community.id)}>
                    <CommunityIcon {...community} /> {community.name}
                  </button>
                ))}
              </div>
            )}
          </nav>
          {mobile && <div className="nav-group mobile-menu-settings">
            <ThemeToggle showLabel />
          </div>}
          </dialog>
        </aside>

        {view === 'leaderboard' && !openId && !profileId ? <Suspense fallback={<LoadingSkeleton label="Loading leaderboard…"><PostSkeleton /></LoadingSkeleton>}>
          <Leaderboard key={account?.id ?? 'guest'} account={account}
          onAccount={() => { if (account) showProfile(account, true); }} onCreate={createPost} /></Suspense> : profileId ? <ProfilePage key={profileId} id={profileId}
            refreshToken={reload} account={account} onAccount={updateAccount} onSignOut={signOut}
            onOpenFocus={openFocusSettings} /> : openId ? <main className="feed post-view" id="feed" tabIndex={-1}>
          {(linkError || !openPost || !openCommunity) && <a className="button back-to-feed" href="/" onClick={backToFeed}>
            <ArrowLeft size={17} aria-hidden="true" /> Back to feed
          </a>}
          {linkError ? <><p className="empty" role="alert">{linkError}</p>
            {account && <CommunityAppeal key={account.id + ':' + openId} postId={openId} />}</> : openPost && openCommunity
            ? <PostPage key={openPost.id} post={openPost} community={openCommunity} actions={actions(openPost)} accountId={account?.id} refreshToken={reload}
              onUpdated={(post) => updatePostFields(post.id, { commentCount: post.commentCount })}
              platform={platform} onBack={backToFeed} onParticipate={canParticipate} reactions={reactions} impressionRef={impressionRef} />
            : <LoadingSkeleton label="Loading post…"><PostSkeleton detail /></LoadingSkeleton>}
        </main> : <main className="feed" id="feed">
          {mobile && <div className="mobile-feed-tabs" role="group" aria-label="Feed views">
            <button type="button" className="mobile-feed-tab" aria-pressed={view === 'home'} onClick={() => changeView('home')}>For you</button>
            <button type="button" className="mobile-feed-tab" aria-pressed={view === 'trending'} onClick={() => changeView('trending')}>Trending</button>
            <button type="button" className="mobile-feed-tab" aria-pressed={view === 'joined'} onClick={() => changeView('joined')}>Joined</button>
            <button type="button" className="mobile-browse" aria-label="Browse communities and settings" aria-expanded={menuOpen}
              aria-controls="site-navigation" onClick={() => setMenuOpen(true)}><LayoutGrid size={21} aria-hidden="true" /></button>
          </div>}
          {activeCommunityId ? <CommunityHeader key={activeCommunityId + ':' + (account?.id ?? 'guest')}
            id={activeCommunityId} accountId={account?.id} order={communityOrder} joined={joined.includes(activeCommunityId)}
            onOrder={changeCommunityOrder} onMembership={changeMembership} onCreate={createPost} onModerated={refresh} />
            : discoveryFeed ? <h1 className="feed-heading-hidden">{desktopHome && view === 'home' ? 'For you' : title}</h1> : <header className="feed-intro" data-enter>
            <div>
              <h1>{title}</h1>
              <p>{description}</p>
            </div>
            {activeCommunity
              ? <CommunityIcon {...activeCommunity} />
              : <Sticker className="feed-decoration" size={79} strokeWidth={1.45} aria-hidden="true" />}
          </header>}
          <div className={desktopHome ? 'feed-controls home-feed-controls' : 'feed-controls'}>
            {desktopHome && <div className="home-feed-tabs" role="group" aria-label="Feed views">
              <button type="button" aria-pressed={view === 'home'} onClick={() => changeView('home')}>For you</button>
              <button type="button" aria-pressed={view === 'trending'} onClick={() => changeView('trending')}>Trending</button>
              <button type="button" aria-pressed={view === 'joined'} onClick={() => changeView('joined')}>Joined</button>
            </div>}
            {mobile && discoveryFeed && <button className="button mobile-surprise" type="button"
              disabled={!visible.length || loading} onClick={surpriseMe}><Shuffle size={16} aria-hidden="true" /> Surprise me</button>}
            {!desktopHome && view === 'trending' && <span className="muted">Past 7 days</span>}
            <div className="feed-info">
              <span aria-live="polite">{shownPosts !== undefined && `${shownPosts.toLocaleString()} ${shownPosts === 1 ? 'post' : 'posts'}${canLoadMore && totalPosts === undefined ? ' loaded' : ''}`}</span>
              <button type="button" className="icon-button" aria-label="Refresh feed" disabled={loading} onClick={refresh}><RefreshCw size={17} aria-hidden="true" /></button>
            </div>
          </div>
          {loadError && <div className="empty" role="alert"><p>{loadError}</p><button type="button" className="button" onClick={refresh}>Retry</button></div>}
          {showFeedSkeleton && <LoadingSkeleton label="Loading posts…" className="post-list">
            <PostSkeleton />
            <PostSkeleton />
          </LoadingSkeleton>}
          {visible.length > 0 && (
            <div className="post-list">
              {visible.map((post) => {
                const community = byId.get(post.community);
                return community && <PostCard key={post.id} post={post} community={community} actions={actions(post)}
                  onOpen={stableOpen} onCommunity={stableCommunity} desktopHome={desktopHome} impressionRef={loading ? undefined : impressionRef}
                  priority={post.id === visible.find(item => item.kind !== 'text')?.id} accountId={account?.id} />;
              })}
            </div>
          )}
          {canLoadMore && <div className="feed-more" ref={homeSentinel}>
            {moreError && <p role="alert">{moreError}</p>}
            <button className="button" type="button" onClick={() => void loadMore()} disabled={moreLoading}>
              {moreLoading ? 'Loading posts…' : 'Load more posts'}
            </button>
            {moreLoading && <LoadingSkeleton label="Loading more posts…" className="post-list">
              <PostSkeleton />
            </LoadingSkeleton>}
          </div>}
          {!visible.length && !loading && !loadError && (
            <div className="empty">
              <h2>{query ? 'No matches' : view === 'saved' ? 'No saved posts yet' : view === 'trending' ? 'No trending posts yet'
                : view === 'joined' ? 'Your joined feed is empty' : 'Nothing here yet'}</h2>
              <p>{query ? 'Try a different search.' : view === 'saved' ? 'Save a post to find it here later.'
                : view === 'trending' ? 'Recent posts appear here as they get Moxies and comments.'
                : view === 'joined' ? 'Join a community to see its posts here.' : 'Be the first to post in this feed.'}</p>
              {query
                ? <button type="button" className="button" onClick={() => setQuery('')}>Clear search</button>
                : view === 'joined' && !account ? <button type="button" className="button button-accent" onClick={openAccount}>Sign in</button>
                : view !== 'saved' && view !== 'joined' && <button type="button" className="button button-accent" onClick={createPost}>Create post</button>}
            </div>
          )}
        </main>}

        {desktopHome ? <DesktopHomeRail canSurprise={visible.length > 0 && !loading}
          onSurprise={surpriseMe} onLeaderboard={() => changeView('leaderboard')} />
          : view !== 'leaderboard' && !openId && !profileId && clips.length > 0 && (
          <aside className="clips" aria-labelledby="clips-title">
            <div className="clips-heading"><h2 id="clips-title">Latest clips</h2><Video size={19} aria-hidden="true" /></div>
            {clips.map((clip) => (
              <a href={postPath(clip.id)} className="clip" key={clip.id} onClick={(event) => showPost(event, clip)}>
                <span className="clip-media">
                  {clip.poster
                    ? <img src={clip.poster} alt="" loading="lazy" />
                    : <video muted playsInline preload="none" aria-hidden="true" />}
                  <span className="clip-play"><Play size={15} fill="currentColor" aria-hidden="true" /></span>
                </span>
                <span className="clip-title">{clip.title}</span>
              </a>
            ))}
            <button type="button" className="clips-more" onClick={() => changeView('videos')}>Browse videos <ArrowUpRight size={17} aria-hidden="true" /></button>
          </aside>
        )}
      </div>
      {mobile && <nav className={profileId ? 'mobile-dock mobile-dock-on-profile' : 'mobile-dock'} aria-label="Main navigation">
        {mobileNavigation.map(({ label, Icon, current, action, disabled }) => (
          <button type="button" key={label} aria-current={current ? 'page' : undefined} disabled={disabled} onClick={action}>
            <span className="mobile-dock-icon"><Icon size={22} aria-hidden="true" /></span>
            <span>{label}</span>
          </button>
        ))}
      </nav>}
      </div>
      {feedback && (
        <div className="notice" role="status">
          <span>{feedback}</span>
          {shareUrl && <input aria-label="Post link" readOnly value={shareUrl} onFocus={(event) => event.currentTarget.select()} />}
          <button type="button" aria-label="Dismiss message" onClick={() => { setFeedback(''); setShareUrl(''); }}><X size={17} aria-hidden="true" /></button>
        </div>
      )}
      {composing && <Suspense fallback={<p role="status">Loading editor…</p>}><Composer communities={communities} platform={platform} signInRequired={!account}
        defaultCommunity={new URLSearchParams(location.search).get('community') ?? undefined}
        onAuthRequired={(expired) => { canParticipate(undefined, expired); }} onPublished={addPost} onClose={closeComposer} /></Suspense>}
      {creatingCommunity && account && <CreateCommunityDialog onClose={() => setCreatingCommunity(false)} onCreated={community => {
        setCreatingCommunity(false);
        setCommunities(current => [...current.filter(item => item.id !== community.id), community]);
        updateJoinedMembership(account.id, community.id, true);
        changeCommunity(community.id);
      }} />}
      {signingIn && <Suspense fallback={<p role="status">Loading sign-in…</p>}>{(usesNeon
        ? <NeonAccountDialog initialError={signInError} onAccount={completeSignIn} onClose={dismissSignIn}
          onOpenFocus={guestProfileEntry ? openFocusSettings : undefined} />
        : <AccountDialog available={authenticationAvailable} onAccount={completeSignIn} onClose={dismissSignIn}
          onOpenFocus={guestProfileEntry ? openFocusSettings : undefined} />)}</Suspense>}
      <FocusMode settingsOpen={focusSettingsOpen} onCloseSettings={() => setFocusSettingsOpen(false)}
        onLimit={() => { closeMenu(); if (composing) closeComposer(); setCreatingCommunity(false); dismissSignIn(); }} />
    </>
  );
}
