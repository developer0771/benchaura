export type TimerPhase = 'idle' | 'focus' | 'break';
export type TimerAction = 'start' | 'pause' | 'reset';
export interface TimerState {
  phase: TimerPhase;
  action: TimerAction;
  duration: number;
  startedAt: number;
  remaining: number;
}

export function secondsLeft(timer: TimerState, now: number) {
  if (timer.action !== 'start' || timer.phase === 'idle') return timer.remaining;
  const elapsed = Math.max(0, now - timer.startedAt);
  return Math.max(0, timer.duration - Math.floor(elapsed / 1000));
}

export function resume(timer: TimerState, now: number): TimerState {
  // Shift the start time by the completed portion so all clients keep the same deadline.
  const remaining = timer.action === 'pause' && timer.remaining > 0 ? timer.remaining : timer.duration;
  return { ...timer, action: 'start', remaining, startedAt: now - (timer.duration - remaining) * 1000 };
}
