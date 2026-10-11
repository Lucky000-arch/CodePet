import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTillyFrameAtTime, selectTillyClip } from './tillyFrames';
import { startTillyPlayback, type TillyPlaybackHost } from './tillyPlayback';

function environment(initiallyHidden = false) {
  let hidden = initiallyHidden;
  const listeners = new Set<() => void>();
  const host: TillyPlaybackHost = {
    now: () => performance.now(),
    isHidden: () => hidden,
    setTimeout: (callback, delay) => setTimeout(callback, delay) as unknown as number,
    clearTimeout: (timer) => clearTimeout(timer),
    onVisibilityChange: (callback) => {
      listeners.add(callback);
      return () => { listeners.delete(callback); };
    },
  };
  return {
    host, listeners,
    setHidden(value: boolean) {
      hidden = value;
      for (const callback of listeners) callback();
    },
  };
}

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => vi.useRealTimers());

describe('Tilly visible-time playback', () => {
  it('pauses all ticking while hidden and resumes without consuming the hidden time', () => {
    const page = environment();
    const clip = selectTillyClip('WORKING');
    const frames: number[] = [];
    const stop = startTillyPlayback(clip, (elapsed) => frames.push(getTillyFrameAtTime(clip, elapsed).column), page.host);
    vi.advanceTimersByTime(600);
    expect(frames).toEqual([0, 1, 2, 3, 4]);
    vi.advanceTimersByTime(50);
    page.setHidden(true);
    expect(vi.getTimerCount()).toBe(0);
    const pausedLength = frames.length;
    vi.advanceTimersByTime(15_000);
    expect(frames).toHaveLength(pausedLength);
    page.setHidden(false);
    expect(frames.at(-1)).toBe(4);
    vi.advanceTimersByTime(99);
    expect(frames.at(-1)).toBe(4);
    vi.advanceTimersByTime(1);
    expect(frames.at(-1)).toBe(5);
    stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(page.listeners.size).toBe(0);
    page.setHidden(true);
    page.setHidden(false);
    vi.advanceTimersByTime(10_000);
    expect(frames.at(-1)).toBe(5);
  });

  it('starts a hidden pet only when the page is shown', () => {
    const page = environment(true);
    const updates = vi.fn();
    const stop = startTillyPlayback(selectTillyClip('WORKING'), updates, page.host);
    vi.advanceTimersByTime(60_000);
    expect(updates).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    page.setHidden(false);
    expect(updates).toHaveBeenLastCalledWith(0);
    expect(vi.getTimerCount()).toBe(1);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('schedules a single long idle hold and releases resources on interruption', () => {
    const page = environment();
    const updates = vi.fn();
    const stop = startTillyPlayback(selectTillyClip('IDLE'), updates, page.host);
    vi.advanceTimersByTime(5599);
    expect(updates).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    stop();
    vi.advanceTimersByTime(10_000);
    expect(updates).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(page.listeners.size).toBe(0);
  });

  it('stops on a full wave sequence and never schedules a resting/petting pose', () => {
    const page = environment();
    const clip = selectTillyClip('CURIOUS');
    const frames: number[] = [];
    const stop = startTillyPlayback(clip, (elapsed) => frames.push(getTillyFrameAtTime(clip, elapsed).column), page.host);
    vi.advanceTimersByTime(10_000);
    expect(frames).toEqual([0, 1, 2, 3]);
    expect(vi.getTimerCount()).toBe(0);
    stop();
    for (const clip of [selectTillyClip('SLEEPING'), selectTillyClip('IDLE', 'petting')]) {
      const update = vi.fn();
      const stop = startTillyPlayback(clip, update, page.host);
      vi.advanceTimersByTime(10_000);
      expect(update).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      expect(page.listeners.size).toBe(0);
      stop();
    }
  });
});
