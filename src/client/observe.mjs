import { OBSERVE_PATH } from '../shared/rpc.mjs';
import { codes } from '../shared/errors.mjs';
import { httpFailure, TransportFailure } from '../shared/diagnostics.mjs';

function streamError(message, code = 'task-station/invalid-stream') {
  return Object.assign(new Error(message), { code, terminal: true });
}

/** Read bounded NDJSON frames; always release the reader, including cancellation while read is pending. */
export async function consumeSnapshots(response, frameSchema, onSnapshot, signal, maxFrameChars = 16 * 1024 * 1024) {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const error = httpFailure(response.status);
    error.terminal = [400, 401, 403, 404].includes(response.status);
    throw error;
  }
  if (!response.body || !response.headers.get('content-type')?.startsWith('application/x-ndjson')) {
    await response.body?.cancel().catch(() => {});
    throw streamError('Invalid observation response');
  }
  const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true });
  const onAbort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', onAbort, { once: true });
  let buffer = '';
  try {
    if (signal.aborted) return;
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) return;
      try { buffer += done ? decoder.decode() : decoder.decode(value, { stream: true }); }
      catch { throw streamError('Invalid UTF-8 observation'); }
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        if (end > maxFrameChars) throw streamError('Observation frame too large');
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        let frame;
        try { frame = frameSchema.parse(JSON.parse(line)); } catch { throw streamError('Invalid observation frame'); }
        if (frame.type === 'error') throw streamError(frame.message, frame.code);
        onSnapshot({ snapshot: frame.snapshot, limits: frame.limits });
      }
      if (buffer.length > maxFrameChars) throw streamError('Observation frame too large');
      if (done) {
        if (buffer.length) throw streamError('Truncated observation frame');
        return;
      }
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function abortableDelay(ms, signal) {
  return new Promise(resolve => {
    const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(); };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
    if (signal.aborted) finish();
  });
}

/** At most five automatic reconnects; only a stable 30s connection resets the failure budget. */
export async function watchSnapshots({ open, frameSchema, onSnapshot, onStatus, signal,
  wait = abortableDelay, now = Date.now, maxRetries = 5, stableMs = 30000 }) {
  let failures = 0;
  while (!signal.aborted) {
    const started = now();
    onStatus(failures ? 'reconnecting' : 'connecting');
    try {
      const response = await open(signal);
      await consumeSnapshots(response, frameSchema, value => { onSnapshot(value); onStatus('live'); }, signal);
      if (signal.aborted) return;
      throw new Error('Observation connection ended');
    } catch (error) {
      if (signal.aborted) return;
      const failure = error.code ? error : new TransportFailure(codes.connection);
      if (error.terminal) { onStatus('stopped', failure); return; }
      failures = now() - started >= stableMs ? 1 : failures + 1;
      if (failures > maxRetries) { onStatus('stopped', failure); return; }
      onStatus('reconnecting', failure);
      await wait(Math.min(500 * 2 ** (failures - 1), 8000), signal);
    }
  }
}

export function createSnapshotObserver(frameSchema, send = (input, init) => globalThis.fetch(input, init)) {
  return options => watchSnapshots({ ...options, frameSchema,
    open: signal => send(OBSERVE_PATH.slice(1), { signal, headers: { accept: 'application/x-ndjson' }, cache: 'no-store' }) });
}
