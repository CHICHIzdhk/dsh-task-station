/** Business errors stay separate from the future Connection wire envelope. */
export const codes = Object.freeze({
  execution: 'task-station/invalid-execution',
  invalidInput: 'task-station/invalid-input',
  notFound: 'task-station/task-not-found',
  sessionMissing: 'task-station/session-not-found',
  sessionArchived: 'task-station/session-archived',
  cycleConflict: 'task-station/cycle-conflict',
  cycleDeadline: 'task-station/cycle-deadline',
  conflict: 'task-station/revision-conflict',
  reused: 'task-station/request-id-reused',
  capacity: 'task-station/capacity-exceeded',
  unavailable: 'task-station/store-unavailable',
  unknown: 'task-station/store-unknown-state',
  closed: 'task-station/closed',
  cancelled: 'task-station/cancelled',
  migration: 'task-station/migration-failed',
  unexpected: 'task-station/unexpected',
  connection: 'task-station/connection-failed',
  serviceUnavailable: 'task-station/service-unavailable',
  invalidResponse: 'task-station/invalid-response',
  invalidStream: 'task-station/invalid-stream',
  authRequired: 'task-station/auth-required',
  forbidden: 'task-station/forbidden',
});

export class TaskStationError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.name = 'TaskStationError';
    this.code = code;
  }
}

export function checkSignal(signal) {
  if (signal?.aborted) throw new TaskStationError(codes.cancelled, 'Operation cancelled before commit');
}

/** Preserve business failures; retain the original cause without exposing it over RPC. */
export function storageFailure(error) {
  if (error instanceof TaskStationError) return error;
  return new TaskStationError(error?.code === 'unknown-state' ? codes.unknown : codes.unavailable,
    error?.code === 'unknown-state' ? 'Storage outcome unknown; close and reopen before reading or writing' : 'Task storage is unavailable',
    { cause: error });
}
