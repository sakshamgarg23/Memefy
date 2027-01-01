export interface Community {
  id: string;
  name: string;
  description: string;
  avatar?: string | null;
}

export type Vote = -1 | 0 | 1;

export interface Post {
  id: string;
  title: string;
  community: string;
  author: string;
  authorId?: string | null;
  authorAvatarId?: string | null;
  body: string;
  kind: 'image' | 'video' | 'text';
  media: string;
  poster: string | null;
  mediaWidth?: number | null;
  mediaHeight?: number | null;
  mediaVariants?: { src: string; width: number; height: number }[];
  alt: string;
  tags: string;
  createdAt: number;
  score: number;
  vote: Vote;
  commentCount: number;
  saved?: boolean;
}

export interface Account {
  id: string;
  handle: string;
  avatarId?: string;
  loginId: string | null;
  verified: boolean;
  usernameChangeAfter: number | null;
}

export interface Comment {
  id: string;
  author: string;
  removed?: boolean;
  authorId?: string | null;
  authorAvatarId?: string | null;
  body: string;
  createdAt: number;
  gifSlug?: string | null;
  parentId?: string | null;
  parentAuthor?: string | null;
  likes?: number;
  liked?: boolean;
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

let accountToken: (() => Promise<string | null>) | undefined;

export function setAccountTokenProvider(provider?: () => Promise<string | null>) {
  accountToken = provider;
}

export async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const token = url.startsWith('/api/') && accountToken ? await accountToken() : null;
  const headers = new Headers(options.headers);
  if (token) headers.set('Authorization', 'Bearer ' + token);
  const response = await fetch(url, { ...options, headers });
  const data = await response.json().catch(() => null);
  if (!response.ok || data == null) throw new ApiError(response.status, data?.error ?? data?.message ?? 'Could not reach the community server.');
  return data as T;
}

export function send<T>(url: string, method: 'POST' | 'PUT', body: object | FormData, signal?: AbortSignal) {
  const headers = new Headers({ 'X-Memeify-Request': '1' });
  if (body instanceof FormData) return request<T>(url, { method, body, headers, signal });
  headers.set('Content-Type', 'application/json');
  return request<T>(url, { method, body: JSON.stringify(body), headers, signal });
}

export function matchesSearch(post: Post, communityName: string, query: string) {
  const text = `${post.title} ${post.body} ${post.author} ${post.alt} ${post.tags} ${communityName}`.toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every((word) => text.includes(word));
}

const ago = new Intl.RelativeTimeFormat('en', { numeric: 'auto', style: 'short' });

export function timeAgo(timestamp: number) {
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes === 0) return 'Just now';
  if (minutes < 60) return ago.format(-minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return ago.format(-hours, 'hour');
  return ago.format(-Math.floor(hours / 24), 'day');
}

export function postPath(id: string) {
  return `/posts/${encodeURIComponent(id)}`;
}

export function communityPath(id: string) {
  return '/c/' + encodeURIComponent(id);
}

export function profilePath(id: string) {
  return `/u/${encodeURIComponent(id)}`;
}

export function stored<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback;
  } catch {
    return fallback;
  }
}

export function store(key: string, value: object | string) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The current session can still use the value.
  }
}
