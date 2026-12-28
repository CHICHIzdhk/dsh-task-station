import { sameExecution, validateExecution, executionForRepeat } from '../shared/execution.mjs';
import { advanceTask, configureRepeat, cycleKey, nextCycleAt } from '../shared/recurrence.mjs';
import { randomUUID } from 'node:crypto';
import { createSchemas, upgradeBoard } from '../shared/schemas.mjs';
import { codes, TaskStationError, checkSignal, storageFailure } from '../shared/errors.mjs';
import { SnapshotObservers } from './observers.mjs';

export const DOMAIN_NAME = 'user_task_station';
const BOARD_KEY = 'default';

/** Compare defined request fields, independent of JSON object insertion order. */
export function samePayload(left, right) {
  if (left.operation !== right.operation) return false;
  const sameArray = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);
  if (left.operation === 'add') return sameArray(left.titles, right.titles);
  if (left.operation === 'create') return left.tasks.length === right.tasks.length && left.tasks.every((task, i) =>
    ['title', 'content', 'dueAt'].every(key => task[key] === right.tasks[i][key]) && (task.repeat ?? 'once') === (right.tasks[i].repeat ?? 'once')
      && Object.hasOwn(task, 'execution') === Object.hasOwn(right.tasks[i], 'execution') && sameExecution(task.execution, right.tasks[i].execution));
  if (left.operation === 'delete') return left.taskId === right.taskId && left.expectedRevision === right.expectedRevision;
  if (left.operation === 'link') return left.taskId === right.taskId && left.linkedSessionId === right.linkedSessionId && left.expectedRevision === right.expectedRevision;
  if (left.operation === 'update') return left.taskId === right.taskId && left.expectedRevision === right.expectedRevision
    && ['title', 'content', 'dueAt', 'repeat', 'execution'].every(key => Object.hasOwn(left.patch, key) === Object.hasOwn(right.patch, key)
      && (key === 'execution' ? sameExecution(left.patch[key], right.patch[key]) : left.patch[key] === right.patch[key]));
  const sameCycles = Object.hasOwn(left, 'expectedCycles') === Object.hasOwn(right, 'expectedCycles')
    && (!left.expectedCycles || Object.keys(left.expectedCycles).length === Object.keys(right.expectedCycles).length
      && Object.keys(left.expectedCycles).every(key => Object.hasOwn(right.expectedCycles, key) && left.expectedCycles[key] === right.expectedCycles[key]));
  return sameCycles && left.completed === right.completed && left.expectedRevision === right.expectedRevision
    && sameArray(left.taskIds, right.taskIds);
}

function parse(schema, value) {
  const result = schema.safeParse(value);
  if (!result.success) throw new TaskStationError(codes.invalidInput, 'Invalid task station input', { cause: result.error });
  return result.data;
}

function resultOf(receipt, replayed) {
  return structuredClone({ operation: receipt.operation, taskIds: receipt.taskIds, tasks: receipt.tasks,
    committedRevision: receipt.committedRevision, replayed });
}

/** Opens the only writer. The caller owns close(), typically through a Cordis effect. */
export async function openTaskStation({ storageDomain, defineDomain, domainTable, z, config, sessionCatalog, clock = { now: () => Date.now(), setTimeout, clearTimeout } }) {
  const schemas = createSchemas(z, config);
  const spec = defineDomain({ name: DOMAIN_NAME, version: 7, compatibleVersions: [1, 2, 3, 4, 5, 6], tables: { boards: domainTable(schemas.board) } });
  let domain;
  try {
    domain = await storageDomain.open(spec);
    const table = domain.table('boards');
    const board = table.get(BOARD_KEY);
    if (board === undefined) await table.put(BOARD_KEY, { formatVersion: 7, revision: 0, tasks: [], receipts: [] });
    else if (board.formatVersion !== 7) {
      try { await table.update(BOARD_KEY, current => upgradeBoard(current, schemas)); }
      catch (error) { throw new TaskStationError(codes.migration, 'Task data upgrade failed; original records were not cleared', { cause: error }); }
    }
    const service = new TaskStationService(domain, schemas, sessionCatalog, clock);
    try { await service.start(); return service; }
    catch (error) {
      try { await service.close(); }
      catch (cleanup) { throw new AggregateError([error, cleanup], 'Task station startup and cleanup failed'); }
      throw error;
    }
  } catch (error) {
    let cause = error;
    try { await domain?.close(); } catch (closeError) {
      cause = new AggregateError([error, closeError], 'Task station initialization and cleanup failed');
    }
    throw storageFailure(cause);
  }
}

/** Single-service queue protects receipt preflight; DSH's Domain serializes durable writes. */
class TaskStationService {
  #domain;
  #clock;
  #timer;
  #sessionCatalog;
  #table;
  #schemas;
  #tail = Promise.resolve();
  #closing = false;
  #closed = false;
  #quarantined = false;
  #closePromise;
  #observers = new SnapshotObservers();

  constructor(domain, schemas, sessionCatalog, clock) {
    this.#clock = clock;
    this.#sessionCatalog = sessionCatalog;
    this.#domain = domain;
    this.#table = domain.table('boards');
    this.#schemas = schemas;
  }

  async start() { await this.refreshCycles(); }

  #armTimer(retry = false) {
    this.#clock.clearTimeout(this.#timer); this.#timer = undefined;
    if (this.#closing || this.#closed || this.#quarantined) return;
    const tasks = this.#read().tasks.filter(task => task.cycle);
    if (!tasks.length) return;
    // One nearest-boundary timer, capped at a minute to notice resume/clock changes. No unchanged writes.
    const remaining = Math.min(...tasks.map(task => Date.parse(nextCycleAt(task)))) - this.#clock.now();
    const delay = retry ? 30000 : Math.min(60000, Math.max(1, remaining));
    this.#timer = this.#clock.setTimeout(() => {
      this.#timer = undefined;
      void this.refreshCycles().catch(error => { this.#observers.close(error); this.#armTimer(true); });
    }, delay);
    this.#timer?.unref?.();
  }

  async #advance(signal) {
    checkSignal(signal);
    const board = this.#read(), now = this.#clock.now();
    const tasks = board.tasks.map(task => advanceTask(task, now));
    if (tasks.every((task, i) => task === board.tasks[i])) return;
    if (board.revision >= Number.MAX_SAFE_INTEGER) throw new TaskStationError(codes.capacity, 'Revision capacity reached');
    try {
      await this.#table.update(BOARD_KEY, current => {
        checkSignal(signal);
        return this.#schemas.currentBoard.parse({ ...current, tasks, revision: current.revision + 1 });
      });
    } catch (error) { throw this.#storageError(error); }
    const committed = this.#read();
    this.#observers.publish(structuredClone({ revision: committed.revision, tasks: committed.tasks }));
  }

  refreshCycles({ signal } = {}) {
    return this.#enqueue(async () => { try { await this.#advance(signal); } finally { this.#armTimer(); } }, signal);
  }

  #assertAvailable() {
    if (this.#closed) throw new TaskStationError(codes.closed, 'Task station is closed');
    if (this.#quarantined) throw new TaskStationError(codes.unknown, 'Close and reopen task storage before use');
  }

  #read() {
    this.#assertAvailable();
    try { return this.#table.get(BOARD_KEY); } catch (error) { throw this.#storageError(error); }
  }

  #storageError(error) {
    const mapped = storageFailure(error);
    if (mapped.code === codes.unknown) {
      this.#quarantined = true;
      this.#observers.close(mapped);
    }
    return mapped;
  }

  async list({ signal } = {}) {
    checkSignal(signal);
    if (this.#closing) throw new TaskStationError(codes.closed, 'Task station is closing');
    return this.#enqueue(async () => {
      try { await this.#advance(signal); const board = this.#read(); return structuredClone({ revision: board.revision, tasks: board.tasks }); }
      finally { this.#armTimer(); }
    }, signal);
  }

  observe({ signal } = {}) {
    checkSignal(signal);
    if (this.#closing) throw new TaskStationError(codes.closed, 'Task station is closing');
    // Reading the initial state and installing the mailbox are synchronous: no subscription gap.
    const board = this.#read();
    const iterator = this.#observers.observe(structuredClone({ revision: board.revision, tasks: board.tasks }), signal);
    void this.refreshCycles({ signal }).catch(error => { if (!signal?.aborted) this.#observers.close(error); });
    return iterator;
  }

  #enqueue(job, signal) {
    if (this.#closing) return Promise.reject(new TaskStationError(codes.closed, 'Task station is closing'));
    const result = this.#tail.then(() => {
      this.#assertAvailable();
      checkSignal(signal);
      return job();
    });
    // Settle the scheduling tail on both branches, while returning the original rejection to the caller.
    this.#tail = result.then(() => undefined, () => undefined);
    return result;
  }

  async sessionChoices(input, { signal } = {}) {
    checkSignal(signal); this.#assertAvailable();
    if (!this.#sessionCatalog) throw new TaskStationError(codes.serviceUnavailable, 'Session catalog unavailable');
    return this.#sessionCatalog.choices(input, { signal });
  }

  async sessionInfo(input, { signal } = {}) {
    checkSignal(signal); this.#assertAvailable();
    if (!this.#sessionCatalog) throw new TaskStationError(codes.serviceUnavailable, 'Session catalog unavailable');
    return this.#sessionCatalog.info(input.sessionIds, { signal });
  }

  async linkSession(input, actor, { signal } = {}) {
    const request = parse(this.#schemas.link, input), trusted = parse(this.#schemas.actor, actor);
    return this.#mutate(request.requestId, trusted, { operation: 'link', taskId: request.taskId,
      linkedSessionId: request.linkedSessionId, expectedRevision: request.expectedRevision }, signal);
  }

  async addTasks(input, actor, { signal } = {}) {
    const request = parse(this.#schemas.add, input);
    const trusted = parse(this.#schemas.actor, actor);
    const payload = { operation: 'add', titles: request.titles };
    return this.#mutate(request.requestId, trusted, payload, signal);
  }

  async createTasks(input, actor, { signal } = {}) {
    const request = parse(this.#schemas.create, input);
    const trusted = parse(this.#schemas.actor, actor);
    return this.#mutate(request.requestId, trusted, { operation: 'create', tasks: request.tasks }, signal);
  }

  async setCompleted(input, actor, { signal } = {}) {
    const request = parse(this.#schemas.setCompleted, input);
    const trusted = parse(this.#schemas.actor, actor);
    const payload = { operation: 'set-completed', taskIds: [...new Set(request.taskIds)].sort(),
      completed: request.completed, expectedRevision: request.expectedRevision,
      ...(request.expectedCycles === undefined ? {} : { expectedCycles: request.expectedCycles }) };
    return this.#mutate(request.requestId, trusted, payload, signal);
  }

  async deleteTask(input, actor, { signal } = {}) {
    const request = parse(this.#schemas.delete, input), trusted = parse(this.#schemas.actor, actor);
    return this.#mutate(request.requestId, trusted, { operation: 'delete', taskId: request.taskId, expectedRevision: request.expectedRevision }, signal);
  }

  async updateTask(input, actor, { signal } = {}) {
    const request = parse(this.#schemas.update, input);
    const trusted = parse(this.#schemas.actor, actor);
    return this.#mutate(request.requestId, trusted, { operation: 'update', taskId: request.taskId,
      patch: request.patch, expectedRevision: request.expectedRevision }, signal);
  }

  #mutate(requestId, actor, payload, signal) {
    return this.#enqueue(async () => {
      const board = this.#read();
      const prior = board.receipts.find(item => item.requestId === requestId);
      if (prior !== undefined) {
        // Tool keys include the trusted session ID; UI actors cannot supply sourceSessionId.
        if (prior.actorScope !== actor.actorScope || prior.operation !== payload.operation || !samePayload(prior.normalizedPayload, payload)) {
          throw new TaskStationError(codes.reused, 'Request identity was already used for different content');
        }
        return resultOf(prior, true);
      }
      await this.#advance(signal);
      checkSignal(signal);
      // Replays above are historical results even if their linked session has since disappeared.
      if (payload.operation === 'link' && payload.linkedSessionId !== null) {
        if (!this.#sessionCatalog) throw new TaskStationError(codes.serviceUnavailable, 'Session catalog unavailable');
        await this.#sessionCatalog.requireActive(payload.linkedSessionId, { signal });
        checkSignal(signal);
      }
      let receipt;
      try {
        await this.#table.update(BOARD_KEY, current => {
          checkSignal(signal);
          if (current.revision >= Number.MAX_SAFE_INTEGER) throw new TaskStationError(codes.capacity, 'Revision capacity reached');
          let tasks;
          let changed;
          const nowMs = this.#clock.now(), now = new Date(nowMs).toISOString();
          const author = actor.actorScope === 'tool' ? 'assistant' : 'user';
          if (payload.operation === 'add' || payload.operation === 'create') {
            const details = payload.operation === 'create' ? payload.tasks : payload.titles.map(title => ({ title, content: '', dueAt: null }));
            if (current.tasks.length + details.length > this.#schemas.limits.maxTasks) {
              throw new TaskStationError(codes.capacity, 'Task capacity reached');
            }
            changed = details.map(detail => {
              const repeat = detail.repeat ?? 'once';
              const execution = validateExecution(repeat, detail.execution === undefined ? executionForRepeat(null, repeat) : detail.execution);
              if (repeat !== 'once' && detail.dueAt !== null) throw new TaskStationError(codes.execution, 'Recurring tasks use execution, not deadlines');
              return { id: randomUUID(), ...detail, execution, ...configureRepeat(null, repeat, detail.dueAt, nowMs, randomUUID), linkedSessionId: null, completed: false,
              createdAt: now, updatedAt: now, completedAt: null, createdBy: author, updatedBy: author,
              ...(actor.sourceSessionId === undefined ? {} : { sourceSessionId: actor.sourceSessionId }) }; });
            tasks = [...current.tasks, ...changed];
          } else if (payload.operation === 'delete') {
            if (current.revision !== payload.expectedRevision) throw new TaskStationError(codes.conflict, 'Task list changed; read it again');
            const target = current.tasks.find(item => item.id === payload.taskId);
            if (!target) throw new TaskStationError(codes.notFound, 'Task no longer exists');
            if (target.cycle && advanceTask(target, nowMs) !== target) throw new TaskStationError(codes.cycleConflict, 'Task cycle changed; read it again');
            tasks = current.tasks.filter(item => item.id !== payload.taskId);
            // Receipts contain the historical removed task, never an active copy. Replays cannot resurrect it.
            changed = [target];
          } else if (payload.operation === 'update' || payload.operation === 'link') {
            if (current.revision !== payload.expectedRevision) throw new TaskStationError(codes.conflict, 'Task list changed; read it again');
            const target = current.tasks.find(item => item.id === payload.taskId);
            if (!target) throw new TaskStationError(codes.notFound, 'Task no longer exists');
            if (target.cycle && advanceTask(target, nowMs) !== target) throw new TaskStationError(codes.cycleConflict, 'Task cycle changed during the operation; read it again');
            const patch = payload.operation === 'link' ? { linkedSessionId: payload.linkedSessionId } : payload.patch;
            const ruleChanged = payload.operation === 'update' && patch.repeat !== undefined && patch.repeat !== target.repeat;
            const repeat = patch.repeat ?? target.repeat;
            if (payload.operation === 'update' && repeat !== 'once' && patch.dueAt != null) throw new TaskStationError(codes.execution, 'Recurring tasks use execution, not deadlines');
            const schedule = payload.operation === 'update' && (ruleChanged || Object.hasOwn(patch, 'dueAt') || Object.hasOwn(patch, 'execution'))
              ? { ...configureRepeat(target, repeat, repeat === 'once' ? Object.hasOwn(patch, 'dueAt') ? patch.dueAt : target.dueAt : null, nowMs, randomUUID),
                execution: validateExecution(repeat, Object.hasOwn(patch, 'execution') ? patch.execution : ruleChanged ? executionForRepeat(target.execution, repeat) : target.execution) } : {};
            const changedFields = { ...patch, ...schedule, ...(ruleChanged ? { completed: false, completedAt: null } : {}) };
            const edited = Object.keys(changedFields).every(key => JSON.stringify(target[key]) === JSON.stringify(changedFields[key])) ? target
              : { ...target, ...changedFields, updatedAt: now, updatedBy: author };
            tasks = current.tasks.map(item => item.id === payload.taskId ? edited : item);
            changed = [edited];
          } else {
            if (current.revision !== payload.expectedRevision) throw new TaskStationError(codes.conflict, 'Task list changed; read it again');
            const targets = new Set(payload.taskIds);
            if (current.tasks.filter(item => targets.has(item.id)).length !== targets.size) {
              throw new TaskStationError(codes.notFound, 'One or more tasks no longer exist');
            }
            for (const task of current.tasks.filter(item => targets.has(item.id) && item.cycle)) {
              if (advanceTask(task, nowMs) !== task || payload.expectedCycles?.[task.id] !== cycleKey(task)) throw new TaskStationError(codes.cycleConflict, 'Task cycle changed; read current cycle before completion');
            }
            tasks = current.tasks.map(item => !targets.has(item.id) || item.completed === payload.completed ? item : {
              ...item, completed: payload.completed, completedAt: payload.completed ? now : null, updatedAt: now, updatedBy: author,
            });
            const byId = new Map(tasks.map(item => [item.id, item]));
            changed = payload.taskIds.map(id => byId.get(id));
          }
          // Keep the complete JSON snapshot below the stream frame limit, including escaped content.
          if ((['add', 'create', 'update', 'link'].includes(payload.operation)) && JSON.stringify({ tasks }).length > 12 * 1024 * 1024) {
            throw new TaskStationError(codes.capacity, 'Task content capacity reached');
          }
          receipt = { requestId, actorScope: actor.actorScope, operation: payload.operation,
            normalizedPayload: payload, committedRevision: current.revision + 1, taskIds: changed.map(item => item.id), tasks: changed };
          // parse validates the next state and clones nested values; current is never mutated.
          return this.#schemas.currentBoard.parse({ formatVersion: 7, revision: current.revision + 1, tasks, receipts: [...current.receipts, receipt] });
        });
      } catch (error) { throw this.#storageError(error); }
      // No cancellation check here: a successful durable commit must remain successful.
      const committed = this.#read();
      this.#observers.publish(structuredClone({ revision: committed.revision, tasks: committed.tasks }));
      this.#armTimer();
      return resultOf(receipt, false);
    }, signal);
  }

  close() {
    if (this.#closePromise === undefined) {
      this.#closing = true;
      this.#clock.clearTimeout(this.#timer); this.#timer = undefined;
      this.#observers.close();
      this.#closePromise = this.#tail.then(async () => {
        await this.#domain.close();
        this.#closed = true;
      });
    }
    return this.#closePromise;
  }
}
