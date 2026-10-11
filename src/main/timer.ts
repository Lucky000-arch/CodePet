import type { TimerAction, TimerState } from '../shared/contracts';

export const MINUTE_MS = 60_000;
export const DEFAULT_FOCUS_MS = 25 * MINUTE_MS;
export const DEFAULT_BREAK_MS = 5 * MINUTE_MS;

export interface TimerTransition {
  state: TimerState;
  completed: 'focus' | 'break' | null;
}

function durationFor(kind: TimerState['kind'], focusMs: number, breakMs: number): number {
  return kind === 'focus' ? focusMs : breakMs;
}

function validMs(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? Math.round(value) : fallback;
}

export function createTimerState(focusMs = DEFAULT_FOCUS_MS, _breakMs = DEFAULT_BREAK_MS): TimerState {
  const focus = validMs(focusMs, DEFAULT_FOCUS_MS);
  return {
    status: 'idle',
    kind: 'focus',
    durationMs: focus,
    remainingMs: focus,
    endsAt: null,
    startedAt: null,
  };
}

export function normalizeTimerState(
  input: Partial<TimerState> | null | undefined,
  focusMs = DEFAULT_FOCUS_MS,
  breakMs = DEFAULT_BREAK_MS,
): TimerState {
  const focus = validMs(focusMs, DEFAULT_FOCUS_MS);
  const rest = validMs(breakMs, DEFAULT_BREAK_MS);
  const kind: TimerState['kind'] = input?.kind === 'break' ? 'break' : 'focus';
  const duration = validMs(input?.durationMs ?? 0, durationFor(kind, focus, rest));
  const rawRemaining = typeof input?.remainingMs === 'number' && Number.isFinite(input.remainingMs)
    ? input.remainingMs
    : duration;
  const remaining = Math.max(0, Math.min(duration, Math.round(rawRemaining)));
  const status: TimerState['status'] = input?.status === 'running' || input?.status === 'paused' ? input.status : 'idle';

  // A running timer is deliberately restored as paused. The saved remaining time
  // is the last observed value, so restarting the app never credits offline time.
  return {
    status: status === 'running' ? 'paused' : status,
    kind,
    durationMs: duration,
    remainingMs: remaining,
    endsAt: status === 'running' ? null : (typeof input?.endsAt === 'number' ? input.endsAt : null),
    startedAt: typeof input?.startedAt === 'number' ? input.startedAt : null,
  };
}

export function applyTimerAction(
  state: TimerState,
  action: TimerAction,
  now = Date.now(),
  focusMs = DEFAULT_FOCUS_MS,
  breakMs = DEFAULT_BREAK_MS,
): TimerTransition {
  const focus = validMs(focusMs, DEFAULT_FOCUS_MS);
  const rest = validMs(breakMs, DEFAULT_BREAK_MS);

  if (action === 'start-focus' || action === 'start-break') {
    const kind: TimerState['kind'] = action === 'start-focus' ? 'focus' : 'break';
    const durationMs = durationFor(kind, focus, rest);
    return {
      completed: null,
      state: { status: 'running', kind, durationMs, remainingMs: durationMs, endsAt: now + durationMs, startedAt: now },
    };
  }

  if (action === 'pause') {
    if (state.status !== 'running') return { completed: null, state };
    const remainingMs = Math.max(0, Math.min(state.durationMs, (state.endsAt ?? now) - now));
    return { completed: null, state: { ...state, status: 'paused', remainingMs, endsAt: null } };
  }

  if (action === 'resume') {
    if (state.status !== 'paused' || state.remainingMs <= 0) return { completed: null, state };
    return { completed: null, state: { ...state, status: 'running', endsAt: now + state.remainingMs, startedAt: state.startedAt ?? now } };
  }

  return {
    completed: null,
    state: {
      ...state,
      status: 'idle',
      remainingMs: state.durationMs,
      endsAt: null,
      startedAt: null,
    },
  };
}

export function tickTimer(state: TimerState, now = Date.now()): TimerTransition {
  if (state.status !== 'running' || state.endsAt === null) return { completed: null, state };
  const remainingMs = Math.max(0, state.endsAt - now);
  if (remainingMs > 0) return { completed: null, state: { ...state, remainingMs } };
  return {
    completed: state.kind,
    state: { ...state, status: 'idle', remainingMs: 0, endsAt: null },
  };
}
