import { executionAt } from '../src/shared/execution.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { harness, stored, ui, tool, deferred } from './harness.mjs';
import runtime from './runtime.cjs';
import { cycleKey, cycleStart, nextCycleAt, REPEAT_MS, beijingMidnight } from '../src/shared/recurrence.mjs';
import { codes } from '../src/shared/errors.mjs';
import { createSchemas } from '../src/shared/schemas.mjs';
import { createRpcSchemas } from '../src/shared/rpc.mjs';
import { createRpcHandler } from '../src/host/rpc.mjs';
import { createTaskTools } from '../src/host/tools.mjs';
import { createTaskStore } from '../src/client/store.mjs';
function fakeClock(iso = '2027-01-01T12:00:00Z') {
  let now = Date.parse(iso), nextId = 0; const timers = new Map();
  return { now: () => now, set: value => { now = typeof value === 'number' ? value : Date.parse(value); },
    setTimeout(fn, ms) { const id = ++nextId; timers.set(id, { fn, ms }); return id; }, clearTimeout(id) { timers.delete(id); }, timers,
    fire() { const [id, entry] = timers.entries().next().value || []; if (entry) { timers.delete(id); entry.fn(); } },
  };
}
async function setup(t, clock = fakeClock()) { const h = await harness({ clock, sessionCatalog: { async requireActive() {} } }); t.after(() => h.close()); return { h, clock }; }
async function add(h, repeat = '1d', execution, requestId = 'create') { return h.service.createTasks({ requestId, tasks: [{ title: 'Daily task', content: 'Practice', dueAt: null, repeat, ...(execution === undefined ? {} : { execution }) }] }, tool); }
async function done(h, task, expectedRevision, requestId = 'done', completed = true) {
  return h.service.setCompleted({ requestId, taskIds: [task.id], completed, expectedRevision, expectedCycles: { [task.id]: cycleKey(task) } }, ui);
}

test('5h exact boundary resets same flexible task and preserves content/link/source', async t => {
  const { h, clock } = await setup(t), start = clock.now();
  const a = await add(h, '5h'); const task = a.tasks[0];
  await h.service.linkSession({ requestId: 'link', taskId: task.id, linkedSessionId: 'conversation', expectedRevision: 1 }, ui);
  await done(h, task, 2);
  clock.set(start + REPEAT_MS['5h'] - 1); assert.equal((await h.service.list()).revision, 3);
  const iterator = h.service.observe(); await iterator.next();
  clock.set(start + REPEAT_MS['5h']); const next = await h.service.list(), changed = next.tasks[0];
  assert.equal(next.revision, 4); assert.equal(changed.id, task.id); assert.equal(changed.completed, false); assert.equal(changed.completedAt, null);
  assert.equal(changed.cycle.index, 1); assert.equal(changed.dueAt, null); assert.deepEqual(changed.execution, { mode: 'free' });
  assert.equal(changed.linkedSessionId, 'conversation'); assert.equal(changed.content, task.content); assert.equal(changed.sourceSessionId, task.sourceSessionId);
  assert.equal(changed.updatedBy, 'system'); assert.equal((await iterator.next()).value.revision, 4); await iterator.return();
  const writes = h.faults.writes; await h.service.list(); await h.service.refreshCycles(); assert.equal(h.faults.writes, writes);
});

test('daily boundary uses Beijing midnight, execution retains its clock time', async t => {
  const { h, clock } = await setup(t, fakeClock('2027-01-01T15:59:59Z'));
  const a = await add(h, '1d', { mode: 'time', day: 1, time: '23:59' });
  assert.equal(a.tasks[0].cycle.anchorAt, '2026-12-31T16:00:00.000Z'); await done(h, a.tasks[0], 1);
  clock.set('2027-01-01T16:00:00Z'); const next = await h.service.list();
  assert.equal(next.tasks[0].completed, false); assert.equal(executionAt(next.tasks[0]), '2027-01-02T15:59:00.000Z'); assert.equal(next.tasks[0].dueAt, null); assert.equal(nextCycleAt(next.tasks[0]), '2027-01-02T16:00:00.000Z');
  assert.equal(beijingMidnight(Date.parse('2027-01-01T16:01:00Z')), Date.parse('2027-01-01T16:00:00Z'));
});

test('7d anchor is setting-day midnight; many missed periods advance once without duplicating records', async t => {
  const { h, clock } = await setup(t, fakeClock('2027-01-03T07:00:00Z')), a = await add(h, '7d'); await done(h, a.tasks[0], 1);
  assert.equal(a.tasks[0].cycle.anchorAt, '2027-01-02T16:00:00.000Z');
  assert.equal(nextCycleAt(a.tasks[0]), '2027-01-09T16:00:00.000Z');
  clock.set(cycleStart(a.tasks[0]) + REPEAT_MS['7d'] * 20 + 1000); const before = h.faults.writes;
  const value = await h.service.list(); assert.equal(h.faults.writes, before + 1); assert.equal(value.revision, 3); assert.equal(value.tasks.length, 1); assert.equal(value.tasks[0].cycle.index, 20);
  assert.equal((await stored(h)).receipts.length, 2);
});

test('closed Host catches up at reopen and close clears exactly the one timer', async t => {
  const { h, clock } = await setup(t), a = await add(h); await done(h, a.tasks[0], 1);
  assert.equal(clock.timers.size, 1); await h.service.close(); assert.equal(clock.timers.size, 0);
  clock.set(clock.now() + 3 * REPEAT_MS['1d']); await h.reopen();
  const value = await h.service.list(); assert.equal(value.tasks[0].cycle.index, 3); assert.equal(value.tasks[0].completed, false); assert.equal(clock.timers.size, 1);
});

test('old completion identity replays the old cycle without marking a new cycle complete', async t => {
  const { h, clock } = await setup(t), a = await add(h), old = a.tasks[0]; await done(h, old, 1);
  clock.set(Date.parse(nextCycleAt(old))); const fresh = await h.service.list(); assert.equal(fresh.revision, 3);
  const replay = await done(h, old, 1); assert.equal(replay.replayed, true); assert.equal(replay.tasks[0].cycle.index, 0);
  assert.equal((await h.service.list()).tasks[0].completed, false);
  await assert.rejects(done(h, old, 3, 'new-call-old-cycle'), { code: codes.cycleConflict });
  await assert.rejects(h.service.setCompleted({ requestId: 'no-cycle', taskIds: [old.id], completed: true, expectedRevision: 3 }, ui), { code: codes.cycleConflict });
  await done(h, fresh.tasks[0], 3, 'new-cycle'); assert.equal((await h.service.list()).tasks[0].completed, true);
});

test('boundary crossed before a delayed write rejects stale revision; no silent current-cycle completion', async t => {
  const { h, clock } = await setup(t), a = await add(h); clock.set(Date.parse(nextCycleAt(a.tasks[0])));
  await assert.rejects(done(h, a.tasks[0], 1), { code: codes.conflict });
  const value = await h.service.list(); assert.equal(value.revision, 2); assert.equal(value.tasks[0].completed, false);
});

test('concurrent reader/writer/timer catch-up advances only once and retains accepted edits', async t => {
  const { h, clock } = await setup(t), a = await add(h); clock.set(Date.parse(nextCycleAt(a.tasks[0])));
  const revision = 2;
  await Promise.all([h.service.list(), h.service.refreshCycles(), h.service.updateTask({ requestId: 'edit-after-boundary', taskId: a.taskIds[0], expectedRevision: revision, patch: { content: 'changed' } }, ui)]);
  const value = await h.service.list(); assert.equal(value.revision, 3); assert.equal(value.tasks[0].cycle.index, 1); assert.equal(value.tasks[0].content, 'changed');
});

test('ordinary edits preserve completion and cycle identity; changing rule starts new identity and pending state', async t => {
  const { h } = await setup(t), a = await add(h); const completed = await done(h, a.tasks[0], 1);
  const edited = await h.service.updateTask({ requestId: 'edit', taskId: a.taskIds[0], expectedRevision: 2, patch: { title: 'new name' } }, ui);
  assert.equal(cycleKey(edited.tasks[0]), cycleKey(completed.tasks[0])); assert.equal(edited.tasks[0].completed, true);
  const changed = await h.service.updateTask({ requestId: 'rule', taskId: a.taskIds[0], expectedRevision: 3, patch: { repeat: '5h' } }, ui);
  assert.notEqual(changed.tasks[0].cycle.id, a.tasks[0].cycle.id); assert.equal(changed.tasks[0].completed, false);
  const once = await h.service.updateTask({ requestId: 'once', taskId: a.taskIds[0], expectedRevision: 4, patch: { repeat: 'once' } }, ui);
  assert.equal(once.tasks[0].cycle, null); assert.equal(once.tasks[0].repeat, 'once');
});

test('recurring deadlines are rejected; execution changes retain completion and cycle identity', async t => {
  const { h, clock } = await setup(t), a = await add(h, '1d'), taskId = a.taskIds[0]; await done(h, a.tasks[0], 1);
  await assert.rejects(h.service.updateTask({ requestId: 'bad', taskId, expectedRevision: 2, patch: { dueAt: new Date(clock.now()).toISOString() } }, ui), { code: codes.execution });
  await assert.rejects(h.service.createTasks({ requestId: 'bad-create', tasks: [{ title: 'a', content: 'b', repeat: '2h' }] }, ui), { code: codes.invalidInput });
  assert.equal((await stored(h)).revision, 2);
  const edit = await h.service.updateTask({ requestId: 'execution', taskId, expectedRevision: 2, patch: { execution: { mode: 'time', day: 1, time: '20:00' } } }, ui);
  assert.equal(edit.tasks[0].completed, true); assert.equal(edit.tasks[0].cycle.id, a.tasks[0].cycle.id); assert.equal(edit.tasks[0].dueAt, null);
});

test('rejected catch-up publishes no new revision, retry succeeds without poisoning scheduling', async t => {
  const { h, clock } = await setup(t), a = await add(h); await done(h, a.tasks[0], 1);
  const iterator = h.service.observe(); await iterator.next();
  // Drain the observation-triggered read before injecting the durable failure.
  await h.service.refreshCycles(); clock.set(Date.parse(nextCycleAt(a.tasks[0]))); h.faults.next = 'reject';
  await assert.rejects(h.service.list(), { code: codes.unavailable }); assert.equal((await stored(h)).revision, 2);
  const waiting = iterator.next(); const value = await h.service.list(); assert.equal(value.revision, 3); assert.equal((await waiting).value.revision, 3); await iterator.return();
});

test('unknown catch-up commit reopens without advancing twice, retaining original completion receipt', async t => {
  const { h, clock } = await setup(t), a = await add(h); await done(h, a.tasks[0], 1);
  clock.set(Date.parse(nextCycleAt(a.tasks[0]))); h.faults.next = 'unknown-after';
  await assert.rejects(h.service.list(), { code: codes.unknown }); await h.reopen(); const value = await h.service.list();
  assert.equal(value.revision, 3); assert.equal(value.tasks[0].cycle.index, 1); assert.equal((await done(h, a.tasks[0], 1)).replayed, true); assert.equal((await stored(h)).revision, 3);
});

test('clock rollback never rewinds cycle or clears current completion; no periodic unchanged writes', async t => {
  const { h, clock } = await setup(t), a = await add(h); clock.set(Date.parse(nextCycleAt(a.tasks[0]))); const value = await h.service.list(); await done(h, value.tasks[0], 2);
  clock.set(Date.parse(a.tasks[0].createdAt)); const writes = h.faults.writes; await h.service.list(); clock.fire(); await h.service.refreshCycles();
  assert.equal(h.faults.writes, writes); assert.equal((await h.service.list()).tasks[0].cycle.index, 1); assert.equal((await h.service.list()).tasks[0].completed, true);
});

test('one timer drives autonomous reset, retries known failures with backoff and drains at close', async t => {
  const { h, clock } = await setup(t), a = await add(h); await done(h, a.tasks[0], 1);
  clock.set(Date.parse(nextCycleAt(a.tasks[0]))); const before = h.faults.writes; clock.fire(); await h.service.refreshCycles();
  assert.equal(h.faults.writes, before + 1); assert.equal((await h.service.list()).tasks[0].completed, false); assert.equal(clock.timers.size, 1);
  assert.ok([...clock.timers.values()][0].ms <= 60000);
  await h.service.close(); assert.equal(clock.timers.size, 0);
});

test('v4 migration preserves links/details/receipts, initializes all prior tasks as once without revision change', async t => {
  const { h } = await setup(t), a = await add(h, 'once'); await h.service.linkSession({ requestId: 'link', taskId: a.taskIds[0], linkedSessionId: 'old-link', expectedRevision: 1 }, ui);
  await h.service.close(); const doc = JSON.parse(await fs.readFile(h.file, 'utf8')), board = doc.tables.boards.default;
  doc.unit.version = 4; board.formatVersion = 4;
  for (const task of [...board.tasks, ...board.receipts.flatMap(r => r.tasks)]) { delete task.repeat; delete task.cycle; delete task.execution; }
  for (const receipt of board.receipts) for (const detail of receipt.normalizedPayload.tasks || []) delete detail.repeat;
  await fs.writeFile(h.file, JSON.stringify(doc)); await h.reopen(); const current = await stored(h);
  assert.equal(current.formatVersion, 7); assert.equal(current.revision, 2); assert.deepEqual(current.tasks, board.tasks.map(task => ({ ...task, repeat: 'once', cycle: null, execution: null })));
  assert.deepEqual(current.receipts.map(r => r.normalizedPayload), board.receipts.map(r => r.normalizedPayload)); assert.equal((await add(h, 'once')).replayed, true);
});

test('RPC and real DSH pipeline create recurring tasks, reject old-cycle completion and render system updates', async t => {
  const { h, clock } = await setup(t), schemas = createSchemas(runtime.z), wire = createRpcSchemas(runtime.z, schemas), rpc = createRpcHandler(h.service, runtime.z, schemas);
  const tools = createTaskTools(h.service, { defineTool: runtime.defineTool, z: runtime.z, schemas });
  await h.ctx.plugin(runtime.SessionData); await h.ctx.plugin(runtime.SessionProjection); await h.ctx.plugin(runtime.SystemPrompt); await h.ctx.plugin(runtime.Tools);
  for (const item of tools) h.ctx.tools.register(item);
  const pipeline = new runtime.ToolExecutionPipeline(h.ctx, { get: name => tools.find(t => t.name === name) });
  async function invoke(name, args, callId) { const p = await pipeline.prepare({ name, arguments: args, callId, agent: { id: 'agent', session: { id: 'session' } }, signal: new AbortController().signal }); return pipeline.complete(p.exec, p.kind === 'dispatch' ? await pipeline.dispatch(p.exec) : p); }
  const created = await invoke('user_tasks_add', { tasks: [{ title: 'English', content: '50 words', repeat: '1d' }] }, 'create'); assert.equal(created.isError, false, JSON.stringify(created));
  const task = created.value.tasks[0];
  const complete = await invoke('user_tasks_set_completed', { taskIds: [task.id], completed: true, expectedRevision: 1, expectedCycles: { [task.id]: cycleKey(task) } }, 'done'); assert.equal(complete.isError, false, JSON.stringify(complete));
  clock.set(Date.parse(nextCycleAt(task))); const listed = await invoke('user_tasks_list', {}, 'list'); assert.equal(listed.isError, false, JSON.stringify(listed)); assert.equal(listed.value.tasks[0].updatedBy, 'system');
  wire.listOutput.parse((await rpc('list', {}, new AbortController().signal, { principal: { kind: 'owner' } })).value);
  const rejected = await invoke('user_tasks_set_completed', { taskIds: [task.id], completed: true, expectedRevision: 3, expectedCycles: { [task.id]: cycleKey(task) } }, 'stale'); assert.equal(rejected.isError, true);
});

test('UI store sends recurring configuration and exact current cycle identity without resetting drafts on updates', async () => {
  const clock = fakeClock(), cycle = { id: 'cycle', index: 3, anchorAt: '2027-01-01T00:00:00.000Z', dueOffsetMs: null }, requests = [];
  const store = createTaskStore(async (endpoint, args) => { requests.push({ endpoint, args }); if (endpoint === 'list') return { snapshot: { revision: 2, tasks: [{ id: 'task', title: 'English', content: '50 words', dueAt: null, repeat: '5h', cycle }] }, limits: {} }; return {}; });
  await store.refresh(); store.openCreate(); store.setEditorField('title', 'A'); store.setEditorField('content', 'B'); store.setEditorField('repeat', '1d'); await store.saveEditor();
  assert.equal(requests.find(r => r.endpoint === 'create').args.tasks[0].repeat, '1d');
  await store.setCompleted('task', true); assert.deepEqual(requests.find(r => r.endpoint === 'complete').args.expectedCycles, { task: 'cycle:3' });
  store.openEdit('task'); store.setEditorField('repeat', '7d'); await store.saveEditor(); assert.equal(requests.find(r => r.endpoint === 'update').args.patch.repeat, '7d'); store.dispose();
});

test('a failed timer closes current observers with a business error, backs off, then recovers', async t => {
  const { h, clock } = await setup(t), a = await add(h); await done(h, a.tasks[0], 1);
  const iterator = h.service.observe(); await iterator.next(); await h.service.refreshCycles();
  clock.set(Date.parse(nextCycleAt(a.tasks[0]))); h.faults.next = 'reject'; clock.fire();
  await assert.rejects(iterator.next(), { code: codes.unavailable }); assert.equal((await stored(h)).revision, 2);
  assert.equal(clock.timers.size, 1); assert.equal([...clock.timers.values()][0].ms, 30000);
  clock.set(clock.now() + 30000); clock.fire(); await h.service.refreshCycles(); assert.equal((await h.service.list()).revision, 3);
});

test('mixed batch completion is atomic and receipt comparison ignores cycle-map insertion order', async t => {
  const { h } = await setup(t), a = await add(h), b = await add(h, '5h', undefined, 'second');
  const request = { requestId: 'batch', taskIds: [...a.taskIds, ...b.taskIds], completed: true, expectedRevision: 2,
    expectedCycles: { [a.taskIds[0]]: cycleKey(a.tasks[0]), [b.taskIds[0]]: 'wrong-cycle' } };
  await assert.rejects(h.service.setCompleted(request, ui), { code: codes.cycleConflict });
  assert.ok((await h.service.list()).tasks.every(t => !t.completed));
  request.expectedCycles[b.taskIds[0]] = cycleKey(b.tasks[0]); await h.service.setCompleted(request, ui);
  assert.equal((await h.service.setCompleted({ ...request, expectedCycles: { [b.taskIds[0]]: cycleKey(b.tasks[0]), [a.taskIds[0]]: cycleKey(a.tasks[0]) } }, ui)).replayed, true);
});

test('closing drains a pending automatic durable update and cannot leave a new timer behind', async t => {
  const { h, clock } = await setup(t), a = await add(h); const entered = deferred(), release = deferred();
  h.faults.beforeWrite = async () => { entered.resolve(); await release.promise; };
  clock.set(Date.parse(nextCycleAt(a.tasks[0]))); clock.fire(); await entered.promise;
  let closed = false; const closing = h.service.close().then(() => { closed = true; }); await Promise.resolve(); assert.equal(closed, false);
  release.resolve(); await closing; assert.equal(clock.timers.size, 0); assert.equal((await stored(h)).revision, 2);
});

test('failed startup catch-up releases its timer and Domain, allowing a clean retry', async t => {
  const { h, clock } = await setup(t), a = await add(h); await h.service.close();
  clock.set(Date.parse(nextCycleAt(a.tasks[0]))); h.faults.next = 'reject';
  await assert.rejects(h.reopen(), { code: codes.unavailable }); assert.equal(clock.timers.size, 0); assert.equal((await stored(h)).revision, 1);
  await h.reopen(); assert.equal((await h.service.list()).revision, 2); assert.equal(clock.timers.size, 1);
});
