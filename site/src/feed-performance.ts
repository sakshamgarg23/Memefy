import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { Post } from './community';

type Connection = EventTarget & { saveData?: boolean; effectiveType?: string; downlink?: number };
export function discoveryBudget() {
  const connection = (navigator as Navigator & { connection?: Connection }).connection;
  if (connection?.saveData || /(^|-)2g$/.test(connection?.effectiveType ?? '')) return { posts: false, images: 0, video: false };
  if (connection?.effectiveType === '3g' || (connection?.downlink !== undefined && connection.downlink < 1.5)) {
    return { posts: true, images: 1, video: false };
  }
  return { posts: true, images: 3, video: true };
}

export function useCurrentCallback<T extends (...args: never[]) => unknown>(callback: T): T {
  const latest = useRef(callback);
  useLayoutEffect(() => { latest.current = callback; });
  return useCallback(((...args: never[]) => latest.current(...args)) as T, []);
}

export const mediaSizes = '(max-width: 630px) calc(100vw - 48px), (max-width: 1100px) 60vw, 650px';
export const imageSources = (post: Post) => post.mediaVariants?.map(variant => `${variant.src} ${variant.width}w`).join(', ') || undefined;

export function useUpcomingImages(posts: Post[], active: boolean) {
  useEffect(() => {
    if (!active || !discoveryBudget().images || !('IntersectionObserver' in window)) return;
    const warmed = new Set<string>();
    const images = new Map<string, HTMLImageElement>();
    const observer = new IntersectionObserver(entries => {
      const visible = entries.filter(entry => entry.isIntersecting);
      if (!visible.length) return;
      const last = Math.max(...visible.map(entry => posts.findIndex(post => post.id === (entry.target as HTMLElement).dataset.feedPost)));
      const upcoming = posts.slice(last + 1).filter(post => post.kind === 'image').slice(0, discoveryBudget().images);
      const relevant = new Set(upcoming.map(post => post.id));
      for (const [id, image] of images) {
        if (!relevant.has(id)) {
          image.srcset = '';
          image.removeAttribute('src');
          images.delete(id);
        }
      }
      for (const post of upcoming) {
        if (warmed.has(post.id)) continue;
        warmed.add(post.id);
        const image = new Image();
        image.decoding = 'async';
        image.fetchPriority = 'low';
        image.sizes = mediaSizes;
        image.srcset = imageSources(post) ?? '';
        image.src = post.mediaVariants?.at(-1)?.src ?? post.media;
        images.set(post.id, image);
      }
    }, { threshold: .1 });
    document.querySelectorAll('[data-feed-post]').forEach(card => observer.observe(card));
    return () => {
      observer.disconnect();
      images.forEach(image => { image.srcset = ''; image.removeAttribute('src'); });
    };
  }, [posts, active]);
}
