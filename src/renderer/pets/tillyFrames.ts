import type { PetState } from '../../shared/contracts';

export type TillyAction = 'none' | 'petting' | 'stretching' | 'tail-flick' | 'pounce' | 'grooming' | 'walk-left' | 'walk-right';

/** The gallery atlas has transparent padding, not eight frames in every row. */
export const TILLY_GRID = { columns: 8, rows: 9, frameWidth: 192, frameHeight: 208 } as const;
export const TILLY_ROWS = {
  idle: { row: 0, frameCount: 6 },
  'run-right': { row: 1, frameCount: 8 },
  'run-left': { row: 2, frameCount: 8 },
  wave: { row: 3, frameCount: 4 },
  jump: { row: 4, frameCount: 5 },
  failed: { row: 5, frameCount: 8 },
  waiting: { row: 6, frameCount: 6 },
  run: { row: 7, frameCount: 6 },
  review: { row: 8, frameCount: 6 },
} as const;

export interface TillyFrame {
  readonly row: number;
  readonly column: number;
}

export interface TillyClip {
  readonly id: string;
  readonly frames: readonly TillyFrame[];
  readonly durationsMs: readonly number[];
  readonly loop: boolean;
  readonly reducedFrame: TillyFrame;
}

export interface TillyFrameProgress extends TillyFrame {
  /** Position in the clip; column is the actual, zero-based atlas frame. */
  readonly sequenceIndex: number;
  /** null means a purposeful static/terminal pose, with no timer to schedule. */
  readonly nextFrameInMs: number | null;
}

type RowName = keyof typeof TILLY_ROWS;

function pose(row: RowName, column: number): TillyFrame {
  return { row: TILLY_ROWS[row].row, column };
}

function rowFrames(row: RowName): readonly TillyFrame[] {
  return Array.from({ length: TILLY_ROWS[row].frameCount }, (_, column) => pose(row, column));
}

function rowClip(id: string, row: RowName, durationsMs: readonly number[] | number, loop: boolean, reducedColumn: number): TillyClip {
  const frames = rowFrames(row);
  return {
    id, frames, loop,
    durationsMs: typeof durationsMs === 'number' ? frames.map(() => durationsMs) : durationsMs,
    reducedFrame: pose(row, reducedColumn),
  };
}

const idle = rowClip('idle', 'idle', [5600, 160, 140, 160, 160, 1300], true, 0);
const wave = rowClip('wave', 'wave', 180, false, 1);
const jump = rowClip('jump', 'jump', 170, false, 2);

/** Only authored poses are used; no recolouring, eye overlays or SVG effects. */
export const TILLY_CLIPS: Readonly<Record<string, TillyClip>> = {
  idle,
  working: rowClip('working', 'run', 150, true, 0),
  thinking: rowClip('review', 'review', [2400, 180, 200, 180, 180, 1600], true, 4),
  curious: wave,
  happy: {
    id: 'happy',
    frames: [...jump.frames, ...wave.frames],
    durationsMs: [...jump.durationsMs, ...wave.durationsMs],
    loop: false,
    reducedFrame: wave.reducedFrame,
  },
  // Failed's fourth cell is the curled, closed-eye rest pose. The fifth
  // includes tears, so it must never be part of the sleeping expression.
  sleeping: {
    id: 'sleeping', frames: [pose('failed', 3)], durationsMs: [1000],
    loop: false, reducedFrame: pose('failed', 3),
  },
  encouraging: wave,
  error: rowClip('concerned', 'failed', 190, false, 1),
  // Idle's closed eyes are contented; Failed's closed eyes are concerned.
  petting: {
    id: 'petting', frames: [pose('idle', 3)], durationsMs: [1000],
    loop: false, reducedFrame: pose('idle', 3),
  },
  // There is no dedicated stretch or groom row. Waiting flexes the tail and
  // raises a front paw; Review supplies the authored paw-to-face/closed eyes.
  stretching: rowClip('stretching', 'waiting', 200, false, 4),
  'tail-flick': rowClip('tail-flick', 'waiting', 170, false, 3),
  pounce: jump,
  grooming: rowClip('grooming', 'review', 200, false, 2),
  'walk-left': rowClip('walk-left', 'run-left', 160, true, 0),
  'walk-right': rowClip('walk-right', 'run-right', 160, true, 0),
};

const stateClips: Record<PetState, TillyClip> = {
  IDLE: TILLY_CLIPS.idle,
  WORKING: TILLY_CLIPS.working,
  THINKING: TILLY_CLIPS.thinking,
  CURIOUS: TILLY_CLIPS.curious,
  HAPPY: TILLY_CLIPS.happy,
  SLEEPING: TILLY_CLIPS.sleeping,
  ENCOURAGING: TILLY_CLIPS.encouraging,
  ERROR: TILLY_CLIPS.error,
};

/** Active gestures/routines take precedence over the ordinary pet state. */
export function selectTillyClip(state: PetState, action: TillyAction = 'none'): TillyClip {
  return action === 'none' ? stateClips[state] : TILLY_CLIPS[action];
}

/** Pure progression, driven by visible elapsed time rather than wall time. */
export function getTillyFrameAtTime(clip: TillyClip, elapsedMs: number, reducedMotion = false): TillyFrameProgress {
  if (reducedMotion) return { ...clip.reducedFrame, sequenceIndex: -1, nextFrameInMs: null };
  const duration = clip.durationsMs.reduce((total, frameMs) => total + frameMs, 0);
  const elapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  let position = clip.loop ? elapsed % duration : Math.min(elapsed, duration);
  for (let index = 0; index < clip.frames.length; index += 1) {
    const last = index === clip.frames.length - 1;
    if (position < clip.durationsMs[index] || last) {
      return {
        ...clip.frames[index], sequenceIndex: index,
        nextFrameInMs: last && !clip.loop ? null : clip.durationsMs[index] - position,
      };
    }
    position -= clip.durationsMs[index];
  }
  // Clips are non-empty by construction; this also gives a safe resting pose
  // if a future caller provides an empty clip.
  return { ...clip.reducedFrame, sequenceIndex: -1, nextFrameInMs: null };
}

/** Percentage positioning keeps exactly one 192x208 cell at every window size. */
export function getTillyFramePosition(frame: TillyFrame): string {
  return `${frame.column * 100 / (TILLY_GRID.columns - 1)}% ${frame.row * 100 / (TILLY_GRID.rows - 1)}%`;
}
