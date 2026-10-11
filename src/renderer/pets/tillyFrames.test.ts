import { describe, expect, it } from 'vitest';
import attribution from '../assets/tilly/attribution.json';
import type { PetState } from '../../shared/contracts';
import {
  TILLY_CLIPS, TILLY_GRID, TILLY_ROWS,
  getTillyFrameAtTime, getTillyFramePosition, selectTillyClip,
  type TillyAction, type TillyFrame,
} from './tillyFrames';

const states: PetState[] = ['IDLE', 'WORKING', 'THINKING', 'CURIOUS', 'HAPPY', 'SLEEPING', 'ENCOURAGING', 'ERROR'];
const actions: TillyAction[] = ['none', 'petting', 'stretching', 'tail-flick', 'pounce', 'grooming', 'walk-left', 'walk-right'];

function expectOccupied(frame: TillyFrame) {
  const row = attribution.grid.rowClips[frame.row];
  expect(row, 'every selected pose belongs to an authored row').toBeDefined();
  expect(frame.column).toBeGreaterThanOrEqual(0);
  expect(frame.column).toBeLessThan(row.frameCount);
  expect(row.alphaBounds[frame.column]).toBeTruthy();
}

describe('Tilly artwork clips', () => {
  it('uses the verified grid rather than the blank cells at the end of short rows', () => {
    expect(TILLY_GRID).toMatchObject({
      columns: attribution.grid.columns, rows: attribution.grid.rows,
      frameWidth: attribution.grid.frameWidth, frameHeight: attribution.grid.frameHeight,
    });
    expect(Object.values(TILLY_ROWS)).toEqual(attribution.grid.rowClips.map(({ row, frameCount }) => ({ row, frameCount })));
    expect(attribution.grid.alpha.transparentPixels).toBeGreaterThan(0);
    expect(attribution.grid.alpha.opaquePixels).toBeGreaterThan(0);
    for (const state of states) {
      for (const action of actions) {
        const clip = selectTillyClip(state, action);
        expect(clip.frames.length).toBeGreaterThan(0);
        expect(clip.durationsMs).toHaveLength(clip.frames.length);
        for (const frame of clip.frames) expectOccupied(frame);
        expectOccupied(clip.reducedFrame);
        for (let elapsed = 0; elapsed <= 20_000; elapsed += 97) {
          expectOccupied(getTillyFrameAtTime(clip, elapsed));
        }
      }
    }
  });

  it('lets a gesture override any state, including waking to contented eyes', () => {
    for (const state of states) {
      expect(selectTillyClip(state, 'petting')).toBe(TILLY_CLIPS.petting);
      expect(getTillyFrameAtTime(selectTillyClip(state, 'petting'), 5000)).toMatchObject({ row: 0, column: 3, nextFrameInMs: null });
    }
    expect(selectTillyClip('WORKING')).toBe(TILLY_CLIPS.working);
    expect(selectTillyClip('WORKING', 'walk-left')).toBe(TILLY_CLIPS['walk-left']);
    expect(selectTillyClip('CURIOUS').frames).toHaveLength(4);
    expect(selectTillyClip('HAPPY').frames).toHaveLength(9);
    expect(selectTillyClip('ERROR').frames).toHaveLength(8);
  });

  it('keeps the curled sleeping pose separate from the neighbouring tear frame', () => {
    for (const elapsed of [0, 100, 3000, 60_000]) {
      expect(getTillyFrameAtTime(selectTillyClip('SLEEPING'), elapsed)).toMatchObject({ row: 5, column: 3, nextFrameInMs: null });
    }
  });

  it('holds idle softly, blinks through all six frames, and wraps at the exact boundary', () => {
    const clip = selectTillyClip('IDLE');
    expect(getTillyFrameAtTime(clip, 5599)).toMatchObject({ column: 0, nextFrameInMs: 1 });
    expect(getTillyFrameAtTime(clip, 5600)).toMatchObject({ column: 1, nextFrameInMs: 160 });
    let elapsed = 0;
    clip.durationsMs.forEach((duration, index) => {
      expect(getTillyFrameAtTime(clip, elapsed).column).toBe(index);
      elapsed += duration;
    });
    expect(getTillyFrameAtTime(clip, elapsed)).toMatchObject({ column: 0, nextFrameInMs: 5600 });
    expect(getTillyFrameAtTime(clip, -1).column).toBe(0);
    expect(getTillyFrameAtTime(clip, NaN).column).toBe(0);
  });

  it('plays one-shot reactions once and stops scheduling on the final pose', () => {
    for (const action of ['pounce', 'stretching', 'tail-flick', 'grooming'] as const) {
      const clip = selectTillyClip('IDLE', action);
      const total = clip.durationsMs.reduce((sum, duration) => sum + duration, 0);
      const last = clip.frames.at(-1);
      expect(getTillyFrameAtTime(clip, total)).toMatchObject({ ...last, nextFrameInMs: null });
      expect(getTillyFrameAtTime(clip, total * 1000)).toMatchObject({ ...last, nextFrameInMs: null });
    }
    for (const action of ['walk-left', 'walk-right'] as const) {
      const clip = selectTillyClip('IDLE', action);
      expect(getTillyFrameAtTime(clip, 1280)).toMatchObject({ ...clip.frames[0], nextFrameInMs: 160 });
    }
  });

  it('offers static expressive reduced-motion poses in every state and action', () => {
    for (const state of states) {
      for (const action of actions) {
        const clip = selectTillyClip(state, action);
        expect(getTillyFrameAtTime(clip, 0, true)).toEqual(getTillyFrameAtTime(clip, 99_999, true));
        expect(getTillyFrameAtTime(clip, 500, true)).toEqual({ ...clip.reducedFrame, sequenceIndex: -1, nextFrameInMs: null });
      }
    }
    expect(getTillyFramePosition({ row: 0, column: 0 })).toBe('0% 0%');
    expect(getTillyFramePosition({ row: 8, column: 7 })).toBe('100% 100%');
  });
});
