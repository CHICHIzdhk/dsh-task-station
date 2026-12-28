import { DAY_MS, REPEAT_MS, beijingMidnight, cycleStart } from '../shared/recurrence.mjs';
/** datetime-local is a wall-clock time in the device timezone, not a UTC substring. */
export function localDateInput(iso) {
  if (!iso) return '';
  const date = new Date(iso), pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
export function deadlineFromLocal(value) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error('invalid-deadline');
  const [year, month, day, hour, minute] = value.split(/[-T:]/).map(Number);
  if (year < 1000 || year > 9999) throw new Error('invalid-deadline');
  const date = new Date(year, month - 1, day, hour, minute);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day || date.getHours() !== hour || date.getMinutes() !== minute) throw new Error('invalid-deadline');
  return date.toISOString();
}

/** Recurring wall-clock inputs always use Beijing time, independent of device timezone. */
export function beijingTimeInput(iso) {
  if (!iso) return '';
  return new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(11, 16);
}

export function deadlineFromCycleTime(value, repeat, { now, cycle } = {}) {
  if (!value) return null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error('invalid-cycle-time');
  const period = REPEAT_MS[repeat];
  if (!period || !Number.isFinite(now)) throw new Error('invalid-cycle-time');
  const start = cycle ? cycleStart({ repeat, cycle }) : repeat === '5h' ? now : beijingMidnight(now);
  const [hour, minute] = value.split(':').map(Number);
  let due = beijingMidnight(start) + hour * 3600000 + minute * 60000;
  // A 5-hour window has at most one occurrence of a time; crossing midnight may select the following day.
  if (repeat === '5h' && due < start) due += DAY_MS;
  if (due < start || due >= start + period) throw new Error('cycle-time-outside');
  return new Date(due).toISOString();
}
