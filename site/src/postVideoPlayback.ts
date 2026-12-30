let activePlayer: { video: HTMLVideoElement; pause: () => void } | undefined;

export function playPostVideoInView(video: HTMLVideoElement) {
  if (!('IntersectionObserver' in window)) return undefined;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const listeners = new AbortController();
  const { signal } = listeners;
  let visible = false;
  let userPaused = false;
  let automaticPause = false;
  let starting = false;

  function pause() {
    if (video.paused) return;
    automaticPause = true;
    video.pause();
  }

  function syncPlayback() {
    const fullscreen = document.fullscreenElement === video;
    if ((!visible && !fullscreen) || document.hidden) {
      pause();
      return;
    }
    if (reducedMotion.matches || userPaused || starting || !video.paused || video.ended) return;
    starting = true;
    video.muted = true;
    void video.play().catch(() => {
      // Native controls remain available if the browser turns down autoplay.
    }).finally(() => { starting = false; });
  }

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
    syncPlayback();
  }, { threshold: 0.5 });
  observer.observe(video);
  document.addEventListener('visibilitychange', syncPlayback, { signal });
  document.addEventListener('fullscreenchange', syncPlayback, { signal });
  reducedMotion.addEventListener('change', syncPlayback, { signal });

  return () => {
    observer.disconnect();
    listeners.abort();
    pause();
    if (activePlayer?.video === video) activePlayer = undefined;
  };
}
