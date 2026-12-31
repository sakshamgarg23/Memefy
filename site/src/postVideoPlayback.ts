let activePlayer: { video: HTMLVideoElement; pause: () => void } | undefined;

export function playPostVideoInView(frame: HTMLElement, video: HTMLVideoElement) {
  const hoverInput = window.matchMedia('(any-hover: hover) and (any-pointer: fine)');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const listeners = new AbortController();
  const { signal } = listeners;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  const preloadObserver = video.preload === 'none' && !connection?.saveData && !connection?.effectiveType?.endsWith('2g')
    ? new IntersectionObserver(([entry], nearby) => {
      if (!entry?.isIntersecting) return;
      nearby.disconnect();
      if (video.preload === 'none') video.preload = 'metadata';
    }, { rootMargin: '0px 0px 300px 0px' })
    : undefined;
  preloadObserver?.observe(frame);
  let visible = false;
  let hovering = false;
  let userPaused = false;
  let automaticPause = false;

  function pause() {
    video.muted = true;
    if (video.paused) return;
    automaticPause = true;
    video.pause();
  }

  const isFullscreen = () => document.fullscreenElement === frame;

  function syncPlayback() {
    if ((!visible && !isFullscreen()) || document.hidden) {
      pause();
      return;
    }
    if (reducedMotion.matches || (hoverInput.matches && !hovering && !isFullscreen()) || userPaused || !video.paused) return;
    video.muted = true;
    void video.play().catch(() => {});
  }

  frame.addEventListener('pointerenter', (event) => {
    if (event.pointerType === 'touch') return;
    hovering = true;
    userPaused = false;
    syncPlayback();
  }, { signal });
  frame.addEventListener('pointerleave', (event) => {
    if (event.pointerType === 'touch') return;
    hovering = false;
    if (!isFullscreen()) pause();
  }, { signal });
  video.addEventListener('play', () => {
    userPaused = false;
    if (activePlayer?.video !== video) activePlayer?.pause();
    activePlayer = { video, pause };
  }, { signal });
  video.addEventListener('pause', () => {
    if (!automaticPause) userPaused = true;
    automaticPause = false;
    if (activePlayer?.video === video) activePlayer = undefined;
  }, { signal });

  const observer = new IntersectionObserver(([entry]) => {
    visible = Boolean(entry?.isIntersecting && entry.intersectionRatio >= 0.5);
    if (entry?.isIntersecting && video.preload === 'none') video.preload = 'metadata';
    syncPlayback();
  }, { threshold: 0.5 });
  observer.observe(frame);
  document.addEventListener('visibilitychange', syncPlayback, { signal });
  document.addEventListener('fullscreenchange', syncPlayback, { signal });
  reducedMotion.addEventListener('change', syncPlayback, { signal });

  return () => {
    preloadObserver?.disconnect();
    observer.disconnect();
    listeners.abort();
    pause();
    if (activePlayer?.video === video) activePlayer = undefined;
  };
}
