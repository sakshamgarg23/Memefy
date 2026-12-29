import { store, stored } from './community';

export interface KlipyGif {
  slug: string;
  title: string;
  preview: string;
  image: string;
}

interface Rendition { url: string }
interface KlipyItem {
  type: string;
  slug?: string;
  title?: string;
  file?: Partial<Record<'xs' | 'sm' | 'md' | 'hd', { gif?: Rendition }>>;
}

const mediaHosts = new Set(['static.klipy.com', 'static1.klipy.com', 'static2.klipy.com']);

// Search slugs may carry a tracking suffix that the Items response omits.
export function klipySlugKey(slug: string) {
  return slug.split('--', 1)[0];
}

function mediaUrl(value?: string) {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && mediaHosts.has(url.host) && !url.username && !url.password) return value;
  } catch { /* An invalid rendition cannot be displayed. */ }
}

export function klipyCustomerId() {
  const key = 'memeify:klipy-customer';
  const previous = stored<string | null>(key, null);
  if (previous) return previous;
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  store(key, id);
  return id;
}

export async function klipyGifs(appKey: string, endpoint: 'trending' | 'search' | 'items', params: URLSearchParams, signal: AbortSignal) {
  const url = `https://api.klipy.com/api/v1/${encodeURIComponent(appKey)}/gifs/${endpoint}?${params}`;
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]), cache: 'no-store', credentials: 'omit' });
  if (response.status === 429) throw new Error('KLIPY’s request limit was reached. Try again later.');
  if (!response.ok) throw new Error('KLIPY GIFs are temporarily unavailable.');
  const result: { result: boolean; data?: { data?: KlipyItem[]; has_next?: boolean } } = await response.json();
  if (!result.result || !Array.isArray(result.data?.data)) throw new Error('Could not load KLIPY GIFs.');
  if (result.data.data.some((item) => item.type === 'ad')) throw new Error('This KLIPY key needs ads disabled in the Partner Panel.');

  const gifs = result.data.data.flatMap((item): KlipyGif[] => {
    const preview = mediaUrl(item.file?.xs?.gif?.url) ?? mediaUrl(item.file?.sm?.gif?.url);
    const image = mediaUrl(item.file?.md?.gif?.url) ?? preview ?? mediaUrl(item.file?.hd?.gif?.url);
    if (item.type !== 'gif' || !item.slug || !image) return [];
    return [{ slug: item.slug, title: item.title || 'Reaction GIF', preview: preview ?? image, image }];
  });
  return { gifs, hasNext: result.data.has_next === true };
}

export function registerKlipyShare(appKey: string, customerId: string, slug: string, query: string) {
  const url = `https://api.klipy.com/api/v1/${encodeURIComponent(appKey)}/gifs/share/${encodeURIComponent(slug)}`;
  void fetch(url, {
    method: 'POST', credentials: 'omit', signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customer_id: customerId, q: query }),
  }).catch(() => {});
}
