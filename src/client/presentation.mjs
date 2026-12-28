import { DAY_MS } from '../shared/recurrence.mjs';
import { localDateInput } from './dates.mjs';

/** A short plain-text preview. Never cut a surrogate pair or change stored content. */
export function contentPreview(content) {
  const lines = content.split('\n').slice(0, 3).join('\n');
  const preview = Array.from(lines).slice(0, 160).join('');
  return { text: preview === content ? content : preview + '…', expandable: preview !== content };
}

/** Calendar shortcuts follow the same device-local timezone as one-time deadline inputs. */
export function quickDeadline(value, offset, now = Date.now()) {
  if (![0, 1].includes(offset) || !Number.isFinite(now)) throw new Error('invalid-shortcut');
  const date = new Date(now); date.setDate(date.getDate() + offset);
  const datePart = localDateInput(date.toISOString()).slice(0, 10);
  const prior = value.split('T')[1];
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(prior || '') ? prior : localDateInput(new Date(now).toISOString()).slice(11);
  return datePart + 'T' + time;
}

/** The caller supplies the same cycle start displayed by the editor; execution always uses Beijing time. */
export function executionPreview(start, day, time) {
  if (!Number.isFinite(start) || !Number.isInteger(day) || day < 1 || day > 7 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const [hour, minute] = time.split(':').map(Number);
  return new Date(start + (day - 1) * DAY_MS + hour * 3600000 + minute * 60000).toISOString();
}

/** Keep raw keystrokes while editing; pad only on blur, so typing 2 then 0 produces 20, not 020. */
export function editClockPart(value, part, raw, finalize = false) {
  if (!['hour', 'minute'].includes(part)) throw new Error('invalid-clock-part');
  const [hour = '', minute = ''] = value === 'free' ? [] : value.split(':');
  const max = part === 'hour' ? 23 : 59;
  const number = Number(raw);
  const next = finalize && raw !== '' && Number.isInteger(number) && number >= 0 && number <= max ? String(number).padStart(2, '0') : raw;
  return part === 'hour' ? `${next}:${minute || '00'}` : `${hour}:${next}`;
}
