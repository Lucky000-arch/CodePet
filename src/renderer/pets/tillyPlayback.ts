import { getTillyFrameAtTime, type TillyClip } from './tillyFrames';

export interface TillyPlaybackHost {
  now(): number;
  isHidden(): boolean;
  setTimeout(callback: () => void, delayMs: number): number;
  clearTimeout(timer: number | undefined): void;
  onVisibilityChange(callback: () => void): () => void;
}

function browserHost(): TillyPlaybackHost {
  return {
    now: () => performance.now(),
    isHidden: () => document.hidden,
    setTimeout: (callback, delayMs) => window.setTimeout(callback, delayMs),
    clearTimeout: (timer) => window.clearTimeout(timer),
    onVisibilityChange: (callback) => {
      document.addEventListener('visibilitychange', callback);
      return () => document.removeEventListener('visibilitychange', callback);
    },
  };
}

/** One timer at frame boundaries, paused visible-time clock, symmetric cleanup. */
export function startTillyPlayback(clip: TillyClip, onElapsed: (elapsedMs: number) => void, host: TillyPlaybackHost = browserHost()): () => void {
  if (clip.frames.length < 2) return () => {};
  let timer: number | undefined;
  let visibleElapsed = 0;
  let startedAt: number | null = null;
  let disposed = false;

  const stop = () => {
    host.clearTimeout(timer);
    timer = undefined;
    if (startedAt !== null) {
      visibleElapsed += host.now() - startedAt;
      startedAt = null;
    }
  };

  const tick = () => {
    if (disposed || host.isHidden() || startedAt === null) return;
    const elapsed = visibleElapsed + host.now() - startedAt;
    const frame = getTillyFrameAtTime(clip, elapsed);
    onElapsed(elapsed);
    // Long idle holds do not wake at 60fps; one-shot terminal poses stop.
    if (frame.nextFrameInMs !== null) {
      timer = host.setTimeout(tick, Math.max(1, Math.ceil(frame.nextFrameInMs)));
    }
  };

  const syncVisibility = () => {
    if (host.isHidden()) {
      stop();
    } else if (!disposed && startedAt === null) {
      startedAt = host.now();
      tick();
    }
  };

  const unsubscribe = host.onVisibilityChange(syncVisibility);
  syncVisibility();
  return () => {
    disposed = true;
    stop();
    unsubscribe();
  };
}
