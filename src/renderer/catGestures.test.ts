import { describe, expect, it } from 'vitest';
import {
  createCatGesture, moveCatGesture, endCatGesture, normalizeCatPoint,
  type CatGestureBounds, type CatGestureEffect, type CatGesturePoint,
} from './catGestures';

const bounds: CatGestureBounds = { left: 0, top: 0, width: 240, height: 260 };
const point = (x: number, y = 80, time = 0, pointerId = 1): CatGesturePoint => ({ x, y, time, pointerId });

describe('Noir click, petting, and drag gestures', () => {
  it('recognizes a stationary head click once', () => {
    const state = createCatGesture(point(100), bounds);
    const release = endCatGesture(state, point(100, 80, 100));
    expect(release).toEqual({ state: null, effects: ['click'] });
    expect(endCatGesture(release.state, point(100, 80, 101), 'lostcapture').effects).toEqual([]);
  });

  it('recognizes slow petting even after a long press', () => {
    let state = createCatGesture(point(100), bounds);
    const effects: CatGestureEffect[] = [];
    for (const sample of [point(120, 80, 4000), point(100, 80, 5000), point(120, 80, 7000)]) {
      const next = moveCatGesture(state, sample);
      state = next.state;
      effects.push(...next.effects);
    }
    expect(effects).toEqual(['pet-start']);
    expect(state?.phase).toBe('petting');
    const continued = moveCatGesture(state, point(100, 80, 8000));
    expect(continued.effects).toEqual(['pet-move']);
    expect(endCatGesture(continued.state, point(100, 80, 8100)).effects).toEqual(['pet-end']);
  });

  it.each([0.75, 1, 1.5])('uses the visible SVG coordinates at %s scale', (scale) => {
    const scaled = { left: 18, top: 31, width: 240 * scale, height: 260 * scale };
    const sample = (x: number, time: number) => point(scaled.left + x * scale, scaled.top + 80 * scale, time);
    let state = createCatGesture(sample(100, 0), scaled);
    for (const p of [sample(120, 200), sample(100, 400), sample(120, 600)]) state = moveCatGesture(state, p).state;
    expect(state?.phase).toBe('petting');
    expect(state?.region).toBe('head');
  });

  it('also accepts vertical strokes and does not require frantic movement', () => {
    let state = createCatGesture(point(120, 65), bounds);
    for (const p of [point(120, 90, 800), point(120, 65, 2000), point(120, 90, 3200)]) state = moveCatGesture(state, p).state;
    expect(state?.phase).toBe('petting');
  });

  it('does not interpret tiny jitter or a single sweep as petting', () => {
    let state = createCatGesture(point(100), bounds);
    for (let index = 1; index <= 80; index++) {
      const next = moveCatGesture(state, point(100 + (index % 2 ? 1 : -1), 80, index * 20));
      expect(next.effects).toEqual([]);
      state = next.state;
    }
    const sweep = moveCatGesture(state, point(160, 80, 2000));
    expect(sweep.effects).toEqual([]);
    expect(endCatGesture(sweep.state, point(160, 80, 2100)).effects).toEqual([]);
  });

  it('cancels head strokes that leave the head, without becoming a drag', () => {
    let state = createCatGesture(point(100), bounds);
    state = moveCatGesture(state, point(120, 80, 300)).state;
    const outside = moveCatGesture(state, point(120, 220, 600));
    expect(outside.state?.phase).toBe('cancelled');
    expect(outside.effects).toEqual([]);
    const back = moveCatGesture(outside.state, point(100, 80, 900));
    expect(back.effects).toEqual([]);
    expect(endCatGesture(back.state, point(100, 80, 1000)).effects).toEqual([]);
  });

  it('ends active petting when the pointer leaves the head', () => {
    let state = createCatGesture(point(100), bounds);
    for (const p of [point(120, 80, 200), point(100, 80, 400), point(120, 80, 600)]) state = moveCatGesture(state, p).state;
    const outside = moveCatGesture(state, point(120, 200, 700));
    expect(outside.effects).toEqual(['pet-end']);
    expect(endCatGesture(outside.state, point(120, 200, 800)).effects).toEqual([]);
  });

  it('starts only one body drag after the threshold and never also clicks', () => {
    const state = createCatGesture(point(100, 200), bounds);
    expect(moveCatGesture(state, point(106, 200, 50)).effects).toEqual([]);
    const start = moveCatGesture(state, point(107, 200, 100));
    expect(start.effects).toEqual(['drag-start', 'drag-move']);
    const move = moveCatGesture(start.state, point(150, 230, 200));
    expect(move.effects).toEqual(['drag-move']);
    const release = endCatGesture(move.state, point(150, 230, 300));
    expect(release.effects).toEqual(['drag-end']);
    expect(endCatGesture(release.state, point(150, 230, 301), 'lostcapture').effects).toEqual([]);
  });

  it.each(['cancel', 'lostcapture', 'blur'] as const)('cancels a body drag once on %s', (reason) => {
    const press = createCatGesture(point(100, 200), bounds);
    const dragging = moveCatGesture(press, point(120, 200, 100));
    const ended = endCatGesture(dragging.state, reason === 'blur' ? null : point(120, 200, 200), reason);
    expect(ended).toEqual({ state: null, effects: ['drag-end'] });
    expect(endCatGesture(ended.state, null, 'blur').effects).toEqual([]);
  });

  it('preserves ownership against another pointer and discards out-of-order moves', () => {
    const state = createCatGesture(point(100, 80, 100, 1), bounds);
    expect(createCatGesture(point(120, 80, 200, 2), bounds, state)).toBe(state);
    expect(moveCatGesture(state, point(140, 80, 200, 2))).toEqual({ state, effects: [] });
    expect(endCatGesture(state, point(100, 80, 300, 2))).toEqual({ state, effects: [] });
    expect(moveCatGesture(state, point(140, 80, 50, 1))).toEqual({ state, effects: [] });
  });

  it('rejects invalid bounds and points and accounts for SVG letterboxing', () => {
    expect(createCatGesture(point(100), { ...bounds, width: 0 })).toBeNull();
    expect(createCatGesture(point(Number.NaN), bounds)).toBeNull();
    expect(createCatGesture(point(-1), bounds)).toBeNull();
    expect(normalizeCatPoint({ x: 120, y: 20 }, { ...bounds, height: 400 })).toBeNull();
    expect(normalizeCatPoint({ x: 120, y: 150 }, { ...bounds, height: 400 })).toEqual({ x: 120, y: 80 });
  });
});
