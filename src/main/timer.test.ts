import { describe, expect, it } from 'vitest';
import { applyTimerAction, createTimerState, normalizeTimerState, tickTimer } from './timer';

describe('focus timer transitions', () => {
  it('starts, pauses with remaining time, and resumes from the pause', () => {
    const initial = createTimerState(1_000, 500);
    const started = applyTimerAction(initial, 'start-focus', 10_000, 1_000, 500).state;
    expect(started.status).toBe('running');
    const paused = applyTimerAction(started, 'pause', 10_400, 1_000, 500).state;
    expect(paused.status).toBe('paused');
    expect(paused.remainingMs).toBe(600);
    const resumed = applyTimerAction(paused, 'resume', 20_000, 1_000, 500).state;
    expect(resumed.endsAt).toBe(20_600);
  });

  it('completes exactly at a deadline and restores running timers paused', () => {
    const started = applyTimerAction(createTimerState(1_000, 500), 'start-break', 2_000, 1_000, 500).state;
    const completed = tickTimer(started, 2_500);
    expect(completed.completed).toBe('break');
    expect(completed.state.status).toBe('idle');
    const restored = normalizeTimerState({ ...started, remainingMs: 250, status: 'running' }, 1_000, 500);
    expect(restored.status).toBe('paused');
    expect(restored.remainingMs).toBe(250);
  });
});
