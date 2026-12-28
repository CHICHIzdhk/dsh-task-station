import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { harness, stored, ui, tool } from './harness.mjs';
import runtime from './runtime.cjs';
import { createSchemas } from '../src/shared/schemas.mjs';
import { createRpcHandler } from '../src/host/rpc.mjs';
import { createRpcSchemas, RpcFailure } from '../src/shared/rpc.mjs';
import { createTaskTools } from '../src/host/tools.mjs';
import { cycleKey, cycleStart, nextCycleAt, DAY_MS } from '../src/shared/recurrence.mjs';
import { executionAt } from '../src/shared/execution.mjs';
import { createTaskStore } from '../src/client/store.mjs';
import { codes } from '../src/shared/errors.mjs';
function fakeClock() { let now = Date.parse('2027-01-03T03:00:00Z'); return { now: () => now, set: value => { now = value; }, setTimeout: () => 1, clearTimeout() {} }; }
async function setup(t) { const clock = fakeClock(), h = await harness({ clock, sessionCatalog: { async requireActive() {} } }); t.after(() => h.close()); return { h, clock }; }
const detail = (repeat, execution) => ({ title: repeat, content: 'Practice', repeat, ...(execution === undefined ? {} : { execution }) });
async function add(h, repeat, execution, requestId = 'create') { return h.service.createTasks({ requestId, tasks: [detail(repeat, execution)] }, tool); }

async function v5Fixture(h) {
  const created = await h.service.createTasks({ requestId: 'legacy-create', tasks: ['5h', '1d', '7d'].map(r => detail(r)) }, tool);
  await h.service.setCompleted({ requestId: 'legacy-done', taskIds: created.taskIds, completed: true, expectedRevision: 1,
    expectedCycles: Object.fromEntries(created.tasks.map(task => [task.id, cycleKey(task)])) }, ui);
  await h.service.linkSession({ requestId: 'legacy-link', taskId: created.taskIds[2], linkedSessionId: 'conversation', expectedRevision: 2 }, ui);
  await h.service.close(); const doc = JSON.parse(await fs.readFile(h.file, 'utf8')), board = doc.tables.boards.default;
  doc.unit.version = 5; board.formatVersion = 5;
  const offsets = { '5h': 7200000, '1d': 23 * 3600000 + 59 * 60000, '7d': 4 * DAY_MS + 10 * 3600000 + 15 * 60000 };
  for (const task of [...board.tasks, ...board.receipts.flatMap(r => r.tasks)]) {
    delete task.execution; task.cycle.dueOffsetMs = offsets[task.repeat]; task.dueAt = new Date(cycleStart(task) + task.cycle.dueOffsetMs).toISOString();
  }
  const originalRequest = { requestId: 'legacy-create', tasks: board.receipts[0].tasks.map(task => ({ title: task.title, content: task.content, repeat: task.repeat, dueAt: task.dueAt })) };
  board.receipts[0].normalizedPayload.tasks = originalRequest.tasks;
  createSchemas(runtime.z).v5Board.parse(board); // Prove fixture is genuinely readable by the old decoder.
  const bytes = JSON.stringify(doc); await fs.writeFile(h.file, bytes);
  return { board: structuredClone(board), bytes, originalRequest };
}

test('defaults: all recurring intervals are free, one-time tasks keep deadline and null execution', async t => {
  const { h } = await setup(t);
  for (const repeat of ['5h', '1d', '7d']) {
    const result = await add(h, repeat, undefined, repeat); assert.deepEqual(result.tasks[0].execution, { mode: 'free' }); assert.equal(result.tasks[0].dueAt, null);
  }
  const once = await h.service.createTasks({ requestId: 'once', tasks: [{ title: 'Once', content: 'Text', dueAt: '2027-01-04T12:00:00Z' }] }, ui);
  assert.equal(once.tasks[0].execution, null); assert.equal(once.tasks[0].dueAt, '2027-01-04T12:00:00.000Z');
});

test('five-hour timing cannot be enabled by service, RPC or model execution', async t => {
  const { h } = await setup(t); const requested = { mode: 'time', day: 1, time: '20:00' };
  await assert.rejects(add(h, '5h', requested), { code: codes.execution });
  const rpc = createRpcHandler(h.service, runtime.z, createSchemas(runtime.z));
  const result = await rpc('create', { operationId: '11111111-1111-4111-8111-111111111111', tasks: [detail('5h', requested)] }, undefined, { principal: { kind: 'owner' } });
  assert.equal(result.error.code, codes.execution); assert.equal((await stored(h)).revision, 0);
  await add(h, '5h'); await assert.rejects(h.service.updateTask({ requestId: 'edit', taskId: (await h.service.list()).tasks[0].id, expectedRevision: 1, patch: { execution: requested } }, ui), { code: codes.execution });
});

test('daily time accepts 00:00–23:59 on day1; invalid day/clock/mode and recurring deadlines never commit', async t => {
  const { h } = await setup(t);
  for (const execution of [{ mode: 'time', day: 2, time: '20:00' }, { mode: 'time', day: 1, time: '24:00' }, { mode: 'free', time: '20:00' }, null, { mode: 'invalid' }]) {
    await assert.rejects(add(h, '1d', execution));
  }
  await assert.rejects(h.service.createTasks({ requestId: 'deadline', tasks: [{ ...detail('1d'), dueAt: '2027-01-03T12:00:00Z' }] }, ui), { code: codes.execution });
  assert.equal((await stored(h)).revision, 0);
  for (const time of ['00:00', '23:59']) {
    const a = await add(h, '1d', { mode: 'time', day: 1, time }, time); assert.equal(a.tasks[0].cycle.dueOffsetMs, null); assert.ok(executionAt(a.tasks[0]));
  }
});

test('weekly scheduled days1–7 map exactly to the cycle-relative Beijing day', async t => {
  const { h } = await setup(t);
  for (let day = 1; day <= 7; day++) {
    const a = await add(h, '7d', { mode: 'time', day, time: '20:15' }, `day${day}`);
    assert.equal(Date.parse(executionAt(a.tasks[0])), cycleStart(a.tasks[0]) + (day - 1) * DAY_MS + 12 * 3600000 + 15 * 60000 + 8 * 3600000);
  }
  await assert.rejects(add(h, '7d', { mode: 'time', day: 8, time: '20:00' }), { code: codes.invalidInput });
});

test('passing an execution time does not complete, stop, or mark a recurring deadline; cycle still advances', async t => {
  const { h, clock } = await setup(t), a = await add(h, '1d', { mode: 'time', day: 1, time: '10:00' });
  clock.set(Date.parse('2027-01-03T12:00:00Z')); let value = await h.service.list(); assert.equal(value.revision, 1); assert.equal(value.tasks[0].completed, false); assert.equal(value.tasks[0].dueAt, null);
  clock.set(Date.parse(nextCycleAt(a.tasks[0]))); value = await h.service.list(); assert.equal(value.tasks[0].cycle.index, 1); assert.deepEqual(value.tasks[0].execution, a.tasks[0].execution);
  assert.equal(executionAt(value.tasks[0]), '2027-01-04T02:00:00.000Z');
});

test('execution editing and switching free preserve completion, identity, cycle, content and link', async t => {
  const { h } = await setup(t), a = await add(h, '7d', { mode: 'time', day: 2, time: '20:00' }), taskId = a.taskIds[0];
  await h.service.setCompleted({ requestId: 'done', taskIds: [taskId], completed: true, expectedRevision: 1, expectedCycles: { [taskId]: cycleKey(a.tasks[0]) } }, ui);
  await h.service.linkSession({ requestId: 'link', taskId, linkedSessionId: 'conversation', expectedRevision: 2 }, ui);
  const before = (await h.service.list()).tasks[0];
  const edited = await h.service.updateTask({ requestId: 'execution', taskId, expectedRevision: 3, patch: { execution: { mode: 'time', day: 6, time: '18:30' } } }, ui);
  for (const key of ['id', 'content', 'completed', 'completedAt', 'sourceSessionId', 'linkedSessionId']) assert.equal(edited.tasks[0][key], before[key]);
  assert.deepEqual(edited.tasks[0].cycle, before.cycle);
  const free = await h.service.updateTask({ requestId: 'free', taskId, expectedRevision: 4, patch: { execution: { mode: 'free' } } }, ui); assert.equal(free.tasks[0].completed, true); assert.equal(executionAt(free.tasks[0]), null);
});

test('frequency changes normalize execution: weekly→daily uses day1; switching to5h forces free', async t => {
  const { h } = await setup(t), a = await add(h, '7d', { mode: 'time', day: 6, time: '20:00' });
  const daily = await h.service.updateTask({ requestId: 'daily', taskId: a.taskIds[0], expectedRevision: 1, patch: { repeat: '1d' } }, ui); assert.deepEqual(daily.tasks[0].execution, { mode: 'time', day: 1, time: '20:00' });
  const five = await h.service.updateTask({ requestId: 'five', taskId: a.taskIds[0], expectedRevision: 2, patch: { repeat: '5h' } }, ui); assert.deepEqual(five.tasks[0].execution, { mode: 'free' });
});

test('execution receipt compares field values independently of key order, rejects changed plan, and retries atomically', async t => {
  const { h } = await setup(t), a = await add(h, '7d'); const input = { requestId: 'edit', taskId: a.taskIds[0], expectedRevision: 1, patch: { execution: { mode: 'time', day: 7, time: '23:59' } } };
  h.faults.next = 'reject'; await assert.rejects(h.service.updateTask(input, ui), { code: codes.unavailable }); assert.equal((await stored(h)).revision, 1);
  await h.service.updateTask(input, ui);
  const replay = await h.service.updateTask({ ...input, patch: { execution: { time: '23:59', day: 7, mode: 'time' } } }, ui); assert.equal(replay.replayed, true);
  await assert.rejects(h.service.updateTask({ ...input, patch: { execution: { mode: 'free' } } }, ui), { code: codes.reused });
});

test('mixed invalid create batches leave no tasks, and queue remains usable after rejection', async t => {
  const { h } = await setup(t);
  await assert.rejects(h.service.createTasks({ requestId: 'batch', tasks: [detail('7d', { mode: 'time', day: 7, time: '20:00' }), detail('5h', { mode: 'time', day: 1, time: '20:00' })] }, ui), { code: codes.execution });
  assert.equal((await stored(h)).tasks.length, 0); await add(h, '5h'); assert.equal((await stored(h)).revision, 1);
});

test('v5 migration converts all old deadlines, preserves source/state/links/normalized receipts and original result', async t => {
  const { h } = await setup(t), legacy = await v5Fixture(h); await h.reopen(); const current = await stored(h);
  assert.equal(current.formatVersion, 7); assert.equal(current.revision, legacy.board.revision);
  assert.deepEqual(current.tasks.map(t => t.execution), [{ mode: 'free' }, { mode: 'time', day: 1, time: '23:59' }, { mode: 'time', day: 5, time: '10:15' }]);
  for (let i = 0; i < 3; i++) { const task = current.tasks[i], old = legacy.board.tasks[i];
    for (const key of ['id', 'title', 'content', 'completed', 'completedAt', 'createdAt', 'updatedAt', 'sourceSessionId', 'linkedSessionId']) assert.equal(task[key], old[key]);
    assert.equal(task.dueAt, null); assert.deepEqual(task.cycle, { ...old.cycle, dueOffsetMs: null });
  }
  assert.deepEqual(current.receipts.map(r => r.normalizedPayload), legacy.board.receipts.map(r => r.normalizedPayload));
  assert.deepEqual(current.receipts.map(r => r.tasks.map(t => t.dueAt)), legacy.board.receipts.map(r => r.tasks.map(t => t.dueAt)));
  const replay = await h.service.createTasks(legacy.originalRequest, tool); assert.equal(replay.replayed, true); assert.equal(replay.tasks[0].dueAt, legacy.board.receipts[0].tasks[0].dueAt);
  assert.equal((await h.service.list()).tasks[0].dueAt, null); const writes = h.faults.writes; await h.reopen(); assert.equal(h.faults.writes, writes);
});

test('failed migration retains old board, releases writer, then succeeds without clearing tasks', async t => {
  const { h } = await setup(t), legacy = await v5Fixture(h); h.faults.next = 'reject';
  await assert.rejects(h.reopen(), { code: codes.migration }); assert.deepEqual(await stored(h), legacy.board); await h.reopen(); assert.equal((await h.service.list()).tasks.length, 3);
});

test('unknown migration commit reopens once with original completion and no duplicate tasks', async t => {
  const { h } = await setup(t); await v5Fixture(h); h.faults.next = 'unknown-after'; await assert.rejects(h.reopen(), { code: codes.migration });
  await h.reopen(); const board = await stored(h); assert.equal(board.revision, 3); assert.equal(board.tasks.length, 3); assert.ok(board.tasks.every(t => t.completed));
});

test('RPC owner/identity rules remain strict and execution appears in snapshots without deadline aliases', async t => {
  const { h } = await setup(t), schemas = createSchemas(runtime.z), wire = createRpcSchemas(runtime.z, schemas), rpc = createRpcHandler(h.service, runtime.z, schemas);
  const payload = { operationId: '11111111-1111-4111-8111-111111111111', tasks: [detail('7d', { mode: 'time', day: 7, time: '20:00' })] };
  const call = (args, kind = 'owner') => rpc('create', args, undefined, { principal: { kind } });
  assert.equal((await call(payload, 'guest')).error.code, codes.forbidden);
  assert.equal((await call({ ...payload, sourceSessionId: 'forged' })).error.code, codes.invalidInput);
  const created = await call(payload); assert.equal(created.ok, true); wire.mutationOutput.parse(created.value);
  const list = await rpc('list', {}, undefined, { principal: { kind: 'owner' } }); wire.listOutput.parse(list.value); assert.equal(list.value.snapshot.tasks[0].execution.day, 7); assert.equal(list.value.snapshot.tasks[0].dueAt, null);
});

test('real DSH pipeline renders new execution, rejects invalid5h plan, and edits a weekly day', async t => {
  const { h } = await setup(t), tools = createTaskTools(h.service, { defineTool: runtime.defineTool, z: runtime.z, schemas: createSchemas(runtime.z) });
  await h.ctx.plugin(runtime.SessionData); await h.ctx.plugin(runtime.SessionProjection); await h.ctx.plugin(runtime.SystemPrompt); await h.ctx.plugin(runtime.Tools);
  for (const item of tools) h.ctx.tools.register(item);
  const pipeline = new runtime.ToolExecutionPipeline(h.ctx, { get: name => tools.find(t => t.name === name) });
  async function invoke(name, args, callId) { const p = await pipeline.prepare({ name, arguments: args, callId, agent: { id: 'agent', session: { id: 'session' } }, signal: new AbortController().signal }); return pipeline.complete(p.exec, p.kind === 'dispatch' ? await pipeline.dispatch(p.exec) : p); }
  const bad = await invoke('user_tasks_add', { tasks: [detail('5h', { mode: 'time', day: 1, time: '20:00' })] }, 'bad'); assert.equal(bad.isError, true);
  const created = await invoke('user_tasks_add', { tasks: [detail('7d', { mode: 'time', day: 3, time: '20:00' })] }, 'create'); assert.equal(created.isError, false, JSON.stringify(created));
  const edited = await invoke('user_tasks_update', { taskId: created.value.taskIds[0], expectedRevision: 1, patch: { execution: { mode: 'time', day: 7, time: '21:30' } } }, 'edit'); assert.equal(edited.isError, false, JSON.stringify(edited)); assert.equal(edited.value.tasks[0].execution.day, 7);
});

test('UI execution settings default free,5h cannot be set, daily forces day1 and weekly keeps selectable day', async () => {
  const calls = [], store = createTaskStore(async (endpoint, payload) => { calls.push({ endpoint, payload }); return endpoint === 'list' ? { snapshot: { revision: 0, tasks: [] }, limits: {} } : {}; });
  await store.refresh(); store.openCreate(); store.setEditorField('title', 'Plan'); store.setEditorField('content', 'Text'); store.setEditorField('repeat', '7d');
  assert.equal(store.getState().editor.values.executionTime, 'free'); store.setEditorField('executionTime', '20:00'); store.setEditorField('executionDay', '6'); store.setEditorField('repeat', '1d'); assert.equal(store.getState().editor.values.executionDay, '1');
  store.setEditorField('repeat', '5h'); store.setEditorField('executionTime', '23:00'); assert.equal(store.getState().editor.values.executionTime, 'free'); await store.saveEditor(); assert.deepEqual(calls.find(c => c.endpoint === 'create').payload.tasks[0].execution, { mode: 'free' }); store.dispose();
});
