import { codes } from '../shared/errors.mjs';
import { errorKey } from './messages.mjs';

/** Presentation only: uncertainty never implies an operation was not committed. */
export function feedbackFor(error, pending) {
  if (error === codes.unknown) return { message: 'recovery', hint: null, retry: false, action: 'retry' };
  const key = errorKey(error, false);
  if (pending) return { message: key === 'unexpected' ? 'unexpected' : 'uncertain', hint: key === 'unexpected' ? 'uncertain' : null, retry: true, action: 'checkOperation' };
  return { message: key, hint: null, retry: true, action: error === 'saved-refresh-failed' ? 'refresh' : 'retry' };
}
