import { useEffect, useState, type CSSProperties } from 'react';
import type { PetState } from '../../shared/contracts';
import spritesheet from '../assets/tilly/spritesheet.webp';
import {
  getTillyFrameAtTime,
  getTillyFramePosition,
  selectTillyClip,
  type TillyAction,
} from './tillyFrames';
import { startTillyPlayback } from './tillyPlayback';
import './SpriteCat.css';

export type { TillyAction } from './tillyFrames';

export interface SpriteCatProps {
  state: PetState;
  reducedMotion: boolean;
  action?: TillyAction;
}

const actionLabels: Record<Exclude<TillyAction, 'none'>, string> = {
  petting: 'purring', stretching: 'stretching', 'tail-flick': 'flicking her tail',
  pounce: 'pouncing', grooming: 'grooming', 'walk-left': 'walking left', 'walk-right': 'walking right',
};

function osReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** The parent passes its combined preference; this also protects standalone use. */
function useOSReducedMotion(): boolean {
  const [reduced, setReduced] = useState(osReducedMotion);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReduced(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  return reduced;
}

export function SpriteCat({ state, reducedMotion, action = 'none' }: SpriteCatProps) {
  const osReduced = useOSReducedMotion();
  const motionLimited = reducedMotion || osReduced;
  const clip = selectTillyClip(state, action);
  const playbackKey = `${state}/${action}/${motionLimited}`;
  const [playback, setPlayback] = useState({ key: playbackKey, elapsedMs: 0 });
  // A new state/action is visible immediately, even before the effect resets its
  // clock. Old frames cannot briefly leak into a click or a petting expression.
  const elapsedMs = playback.key === playbackKey ? playback.elapsedMs : 0;
  const frame = getTillyFrameAtTime(clip, elapsedMs, motionLimited);

  useEffect(() => {
    setPlayback({ key: playbackKey, elapsedMs: 0 });
    if (motionLimited || clip.frames.length < 2) return;
    return startTillyPlayback(clip, (elapsed) => setPlayback({ key: playbackKey, elapsedMs: elapsed }));
  }, [clip, motionLimited, playbackKey]);

  const spriteStyle = {
    backgroundImage: `url("${spritesheet}")`,
    '--tilly-frame-position': getTillyFramePosition(frame),
    '--tilly-still-position': getTillyFramePosition(clip.reducedFrame),
  } as CSSProperties;
  const label = action === 'none'
    ? `Tilly is ${state === 'ERROR' ? 'concerned (error)' : state.toLowerCase()}`
    : `Tilly is ${actionLabels[action]} (${state.toLowerCase()})`;

  return (
    <div
      className={`cat-stage cat-${state.toLowerCase()} cat-action-${action} tilly-stage${motionLimited ? ' motion-reduced' : ''}`}
      role="img"
      aria-label={label}
      data-animation={clip.id}
      data-frame={frame.column}
      data-row={frame.row}
      data-sequence-frame={frame.sequenceIndex}
    >
      <span className="tilly-sprite" style={spriteStyle} aria-hidden="true" />
    </div>
  );
}
