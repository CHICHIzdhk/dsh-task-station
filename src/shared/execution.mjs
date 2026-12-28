import { DAY_MS, cycleStart } from './recurrence.mjs';
import { codes, TaskStationError } from './errors.mjs';
export const validClock = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
export function validExecution(repeat, execution) {
  if (repeat === 'once') return execution === null;
  if (execution?.mode === 'free') return true;
  return repeat !== '5h' && execution?.mode === 'time' && validClock(execution.time)
    && Number.isInteger(execution.day) && execution.day >= 1 && execution.day <= (repeat === '1d' ? 1 : 7);
}
export function validateExecution(repeat, execution) {
  if (!validExecution(repeat, execution)) throw new TaskStationError(codes.execution, 'Invalid execution setting for this repeat interval');
  return execution;
}
export function executionForRepeat(previous, repeat) {
  if (repeat === 'once') return null;
  if (repeat === '5h' || !previous || previous.mode === 'free') return { mode: 'free' };
  return { ...previous, day: repeat === '1d' ? 1 : previous.day };
}
export function executionAt(task) {
  if (!task.cycle || task.execution?.mode !== 'time') return null;
  const [hours, minutes] = task.execution.time.split(':').map(Number);
  return new Date(cycleStart(task) + (task.execution.day - 1) * DAY_MS + hours * 3600000 + minutes * 60000).toISOString();
}
export function sameExecution(left, right) {
  if (left == null || right == null) return left === right;
  return left.mode === right.mode && left.time === right.time && left.day === right.day;
}
/** Convert old cycle deadlines without interpreting them as new deadlines. Receipts retain historical values. */
export function upgradeExecutionTask(task, historical = false) {
  const repeat = task.repeat ?? 'once', cycle = task.cycle ?? null;
  let execution = null;
  if (repeat !== 'once') {
    execution = task.execution ?? { mode: 'free' };
    if (task.execution === undefined && repeat !== '5h' && task.dueAt && cycle?.dueOffsetMs !== null) {
      execution = { mode: 'time', time: new Date(Date.parse(task.dueAt) + 8 * 3600000).toISOString().slice(11, 16),
        day: Math.floor(cycle.dueOffsetMs / DAY_MS) + 1 };
    }
  }
  return { ...task, content: task.content ?? '', linkedSessionId: task.linkedSessionId ?? null, repeat, execution,
    dueAt: repeat === 'once' || historical ? task.dueAt ?? null : null,
    cycle: cycle && !historical ? { ...cycle, dueOffsetMs: null } : cycle };
}
