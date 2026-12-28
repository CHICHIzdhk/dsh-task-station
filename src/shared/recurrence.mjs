import { codes, TaskStationError } from './errors.mjs';
export const DAY_MS = 86400000;
export const REPEAT_MS = Object.freeze({ '5h': 18000000, '1d': DAY_MS, '7d': 7 * DAY_MS });
export const beijingMidnight = now => Math.floor((now + 8 * 3600000) / DAY_MS) * DAY_MS - 8 * 3600000;
export const cycleKey = task => task?.cycle ? `${task.cycle.id}:${task.cycle.index}` : null;
export const cycleStart = task => task?.cycle ? Date.parse(task.cycle.anchorAt) + task.cycle.index * REPEAT_MS[task.repeat] : null;
export const nextCycleAt = task => task?.cycle ? new Date(cycleStart(task) + REPEAT_MS[task.repeat]).toISOString() : null;
function offsetFor(dueAt, start, period) {
  if (dueAt === null) return null;
  const offset = Date.parse(dueAt) - start;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= period) throw new TaskStationError(codes.cycleDeadline, 'Recurring deadline must fall within the current cycle');
  return offset;
}
/** Rule changes start a new identity and reset completion; ordinary edits keep the current cycle. */
export function configureRepeat(task, repeat, dueAt, now, newId) {
  if (repeat === 'once') return { repeat, cycle: null, dueAt };
  const period = REPEAT_MS[repeat];
  if (!period) throw new TaskStationError(codes.invalidInput, 'Invalid repeat interval');
  const changed = !task?.cycle || task.repeat !== repeat;
  const anchor = changed ? (repeat === '5h' ? now : beijingMidnight(now)) : Date.parse(task.cycle.anchorAt);
  const index = changed ? 0 : task.cycle.index;
  const start = anchor + index * period;
  return { repeat, dueAt, cycle: { id: changed ? newId() : task.cycle.id, anchorAt: new Date(anchor).toISOString(),
    index, dueOffsetMs: offsetFor(dueAt, start, period) } };
}
export function advanceTask(task, now) {
  if (!task.cycle) return task;
  const period = REPEAT_MS[task.repeat];
  const index = Math.max(task.cycle.index, Math.floor((now - Date.parse(task.cycle.anchorAt)) / period));
  if (index === task.cycle.index) return task;
  const cycle = { ...task.cycle, index };
  return { ...task, cycle, completed: false, completedAt: null,
    dueAt: cycle.dueOffsetMs === null ? null : new Date(Date.parse(cycle.anchorAt) + index * period + cycle.dueOffsetMs).toISOString(),
    updatedAt: new Date(now).toISOString(), updatedBy: 'system' };
}
export function validCycle(task) {
  if (task.repeat === 'once') return task.cycle === null;
  if (!task.cycle) return false;
  const anchor = Date.parse(task.cycle.anchorAt), period = REPEAT_MS[task.repeat];
  if (task.repeat !== '5h' && anchor !== beijingMidnight(anchor)) return false;
  if (task.cycle.dueOffsetMs === null) return task.dueAt === null;
  return task.cycle.dueOffsetMs >= 0 && task.cycle.dueOffsetMs < period
    && Date.parse(task.dueAt) === anchor + task.cycle.index * period + task.cycle.dueOffsetMs;
}
