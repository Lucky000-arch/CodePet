export interface CatGesturePoint {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly time: number;
}

export interface CatGestureBounds {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface CatPoint {
  readonly x: number;
  readonly y: number;
}

export type CatGesturePhase = 'press' | 'petting' | 'dragging' | 'cancelled';
export type CatGestureEndReason = 'up' | 'cancel' | 'lostcapture' | 'blur';
export type CatGestureEffect = 'click' | 'pet-start' | 'pet-move' | 'pet-end' | 'drag-start' | 'drag-move' | 'drag-end';

export interface CatGestureState {
  readonly pointerId: number;
  readonly region: 'head' | 'body';
  readonly phase: CatGesturePhase;
  readonly bounds: CatGestureBounds;
  readonly start: CatGesturePoint;
  readonly last: CatGesturePoint;
  readonly normalizedStart: CatPoint;
  readonly strokeLast: CatPoint;
  readonly axis: 'x' | 'y' | null;
  readonly direction: number;
  readonly extreme: number;
  readonly pathLength: number;
  readonly reversals: number;
  readonly clickEligible: boolean;
}

export interface CatGestureResult {
  readonly state: CatGestureState | null;
  readonly effects: readonly CatGestureEffect[];
}

export const CAT_GESTURE_THRESHOLDS = {
  viewBoxWidth: 240,
  viewBoxHeight: 260,
  headFraction: 0.55,
  dragDistance: 6,
  jitterDistance: 2,
  strokeDistance: 12,
  petPathLength: 36,
  petReversals: 2,
  petHoldMs: 180,
} as const;

function validPoint(point: CatGesturePoint): boolean {
  return Number.isInteger(point.pointerId) && Number.isFinite(point.x) && Number.isFinite(point.y)
    && Number.isFinite(point.time) && point.time >= 0;
}

function validBounds(bounds: CatGestureBounds): boolean {
  return Number.isFinite(bounds.left) && Number.isFinite(bounds.top) && Number.isFinite(bounds.width)
    && Number.isFinite(bounds.height) && bounds.width > 0 && bounds.height > 0;
}

// Match the SVG's default xMidYMid/meet layout, including any letterboxing in the stage.
export function normalizeCatPoint(point: CatPoint, bounds: CatGestureBounds): CatPoint | null {
  if (!validBounds(bounds) || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  const { viewBoxWidth, viewBoxHeight } = CAT_GESTURE_THRESHOLDS;
  const scale = Math.min(bounds.width / viewBoxWidth, bounds.height / viewBoxHeight);
  const left = bounds.left + (bounds.width - viewBoxWidth * scale) / 2;
  const top = bounds.top + (bounds.height - viewBoxHeight * scale) / 2;
  const x = (point.x - left) / scale;
  const y = (point.y - top) / scale;
  if (x < 0 || x > viewBoxWidth || y < 0 || y > viewBoxHeight) return null;
  return { x, y };
}

function inHead(point: CatPoint): boolean {
  return point.y <= CAT_GESTURE_THRESHOLDS.viewBoxHeight * CAT_GESTURE_THRESHOLDS.headFraction;
}

// An existing press keeps ownership; a second pointer cannot replace it.
export function createCatGesture(point: CatGesturePoint, bounds: CatGestureBounds, current: CatGestureState | null = null): CatGestureState | null {
  if (current) return current;
  if (!validPoint(point)) return null;
  const normalized = normalizeCatPoint(point, bounds);
  if (!normalized) return null;
  return {
    pointerId: point.pointerId,
    region: inHead(normalized) ? 'head' : 'body',
    phase: 'press',
    bounds: { ...bounds },
    start: { ...point },
    last: { ...point },
    normalizedStart: normalized,
    strokeLast: normalized,
    axis: null,
    direction: 0,
    extreme: 0,
    pathLength: 0,
    reversals: 0,
    clickEligible: true,
  };
}

export function moveCatGesture(state: CatGestureState | null, point: CatGesturePoint, bounds: CatGestureBounds | undefined = state?.bounds): CatGestureResult {
  if (!state || point.pointerId !== state.pointerId || !validPoint(point) || point.time < state.last.time || !bounds) {
    return { state, effects: [] };
  }
  const distance = Math.hypot(point.x - state.start.x, point.y - state.start.y);
  let next: CatGestureState = {
    ...state,
    bounds: { ...bounds },
    last: { ...point },
    clickEligible: state.clickEligible && distance <= CAT_GESTURE_THRESHOLDS.dragDistance,
  };
  if (state.phase === 'cancelled') return { state: next, effects: [] };

  if (state.region === 'body') {
    if (state.phase !== 'dragging' && distance > CAT_GESTURE_THRESHOLDS.dragDistance) {
      return { state: { ...next, phase: 'dragging', clickEligible: false }, effects: ['drag-start', 'drag-move'] };
    }
    const moved = point.x !== state.last.x || point.y !== state.last.y;
    return { state: next, effects: state.phase === 'dragging' && moved ? ['drag-move'] : [] };
  }

  const normalized = normalizeCatPoint(point, bounds);
  if (!normalized || !inHead(normalized)) {
    // A head press is never converted into a window drag, even after leaving the head.
    return { state: { ...next, phase: 'cancelled', clickEligible: false }, effects: state.phase === 'petting' ? ['pet-end'] : [] };
  }

  const step = Math.hypot(normalized.x - state.strokeLast.x, normalized.y - state.strokeLast.y);
  if (step >= CAT_GESTURE_THRESHOLDS.jitterDistance) {
    next = { ...next, pathLength: state.pathLength + step, strokeLast: normalized };
  }
  let { axis, direction, extreme, reversals } = state;
  if (!axis) {
    const dx = normalized.x - state.normalizedStart.x;
    const dy = normalized.y - state.normalizedStart.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) >= CAT_GESTURE_THRESHOLDS.strokeDistance) {
      axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
      direction = Math.sign(axis === 'x' ? dx : dy);
      extreme = normalized[axis];
    }
  } else {
    const along = normalized[axis];
    if ((along - extreme) * direction > 0) extreme = along;
    else if ((extreme - along) * direction >= CAT_GESTURE_THRESHOLDS.strokeDistance) {
      direction *= -1;
      extreme = along;
      reversals += 1;
    }
  }
  next = { ...next, axis, direction, extreme, reversals };
  if (state.phase === 'petting') return { state: next, effects: step >= CAT_GESTURE_THRESHOLDS.jitterDistance ? ['pet-move'] : [] };
  if (reversals >= CAT_GESTURE_THRESHOLDS.petReversals && next.pathLength >= CAT_GESTURE_THRESHOLDS.petPathLength
      && point.time - state.start.time >= CAT_GESTURE_THRESHOLDS.petHoldMs) {
    return { state: { ...next, phase: 'petting', clickEligible: false }, effects: ['pet-start'] };
  }
  return { state: next, effects: [] };
}

// Pass null with reason 'blur' to cancel the owner without a pointer event.
export function endCatGesture(state: CatGestureState | null, point: CatGesturePoint | null, reason: CatGestureEndReason = 'up', bounds: CatGestureBounds | undefined = state?.bounds): CatGestureResult {
  if (!state || (reason !== 'blur' && point?.pointerId !== state.pointerId)) return { state, effects: [] };
  if (state.phase === 'dragging') return { state: null, effects: ['drag-end'] };
  if (state.phase === 'petting') return { state: null, effects: ['pet-end'] };
  if (reason !== 'up' || !point || !validPoint(point) || point.time < state.last.time || !state.clickEligible || state.phase === 'cancelled' || !bounds) {
    return { state: null, effects: [] };
  }
  const normalized = normalizeCatPoint(point, bounds);
  const withinClickDistance = Math.hypot(point.x - state.start.x, point.y - state.start.y) <= CAT_GESTURE_THRESHOLDS.dragDistance;
  const click = normalized && withinClickDistance && (state.region !== 'head' || inHead(normalized));
  return { state: null, effects: click ? ['click'] : [] };
}
