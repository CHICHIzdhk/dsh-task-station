import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { harness, stored, ui, tool } from './harness.mjs';
import runtime from './runtime.cjs';
import { codes } from '../src/shared/errors.mjs';
import { createSchemas } from '../src/shared/schemas.mjs';
import { createRpcHandler } from '../src/host/rpc.mjs';
import { createTaskTools } from '../src/host/tools.mjs';
import { createTaskStore } from '../src/client/store.mjs';
import { localDateInput, deadlineFromLocal } from '../src/client/dates.mjs';
import { RpcFailure } from '../src/shared/rpc.mjs';

const detailed = (requestId = 'create') => ({ requestId, tasks: [
  { title: ' 高等数学 ', content: '120分钟集训\n练习1–10题', dueAt: '2027-01-02T20:00:00+08:00' },
  { title: '英语', content: '背50个单词' },
] });
async function setup(t, config) { const h = await harness({ config }); t.after(() => h.close()); return h; }

test('detailed creation is one durable mutation; normalization, replay and editing survive reopen', async t => {
  const h = await setup(t), observer = h.service.observe(); await observer.next();
  const first = await h.service.createTasks(detailed(), tool);
  assert.equal(first.operation, 'create'); assert.equal(first.committedRevision, 1);
  assert.equal(first.tasks[0].title, '高等数学'); assert.equal(first.tasks[0].dueAt, '2027-01-02T12:00:00.000Z'); assert.equal(first.tasks[1].dueAt, null);
  assert.equal((await observer.next()).value.revision, 1);
  const same = detailed(); same.tasks[0] = { dueAt: '2027-01-02T12:00:00Z', content: same.tasks[0].content, title: '高等数学' };
  assert.equal((await h.service.createTasks(same, tool)).replayed, true);
  const changed = detailed(); changed.tasks[0].content = 'different';
  await assert.rejects(h.service.createTasks(changed, tool), { code: codes.reused });
  await h.reopen(); assert.equal((await stored(h)).revision, 1);
  assert.deepEqual((await h.service.list()).tasks, first.tasks);
  await observer.return();
});

test('invalid detail batches, forged identity, capacity and rejected writes leave no partial tasks', async t => {
  const h = await setup(t, { maxTasks: 2 });
  for (const bad of [{ title: 'a', content: '' }, { title: 'a', content: '  ' }, { title: 'a', content: 'x'.repeat(5001) }, { title: 'a', content: 'x', dueAt: 'tomorrow' }, { title: 'a', content: 'x', sourceSessionId: 'forged' }]) {
    await assert.rejects(h.service.createTasks({ requestId: 'bad', tasks: [detailed().tasks[0], bad] }, ui), { code: codes.invalidInput });
  }
  assert.equal((await stored(h)).revision, 0);
  h.faults.next = 'reject'; await assert.rejects(h.service.createTasks(detailed(), ui), { code: codes.unavailable });
  assert.equal((await stored(h)).tasks.length, 0);
  await h.service.createTasks(detailed(), ui);
  await assert.rejects(h.service.createTasks(detailed('overflow'), ui), { code: codes.capacity });
  assert.equal((await stored(h)).revision, 1);
});

test('v2 to current migration preserves all task details and historical receipt identities exactly', async t => {
  const h = await setup(t); const old = await h.service.addTasks({ requestId: 'old-add', titles: ['legacy'] }, tool);
  await h.service.updateTask({ requestId: 'old-edit', taskId: old.taskIds[0], patch: { content: 'existing detail', dueAt: '2027-02-01T10:15:19Z' }, expectedRevision: 1 }, ui);
  await h.service.close(); const doc = JSON.parse(await fs.readFile(h.file, 'utf8'));
  doc.unit.version = 2; doc.tables.boards.default.formatVersion = 2;
  for (const task of [...doc.tables.boards.default.tasks, ...doc.tables.boards.default.receipts.flatMap(r => r.tasks)]) { delete task.linkedSessionId; delete task.repeat; delete task.cycle; delete task.execution; }
  const before = structuredClone(doc.tables.boards.default); await fs.writeFile(h.file, JSON.stringify(doc));
  await h.reopen(); const after = await stored(h);
  assert.equal(after.formatVersion, 7); assert.equal(after.revision, before.revision);
  assert.deepEqual(after.tasks, before.tasks.map(task => ({ ...task, linkedSessionId: null, repeat: 'once', cycle: null, execution: null })));
  assert.deepEqual(after.receipts, before.receipts.map(receipt => ({ ...receipt, tasks: receipt.tasks.map(task => ({ ...task, linkedSessionId: null, repeat: 'once', cycle: null, execution: null })) })));
  const replay = await h.service.addTasks({ requestId: 'old-add', titles: ['legacy'] }, tool);
  assert.equal(replay.replayed, true); assert.equal((await stored(h)).revision, 2);
});

test('owner RPC creates complete tasks and rejects extra identities and non-owner writes', async t => {
  const h = await setup(t), handler = createRpcHandler(h.service, runtime.z, createSchemas(runtime.z));
  const payload = { operationId: '11111111-1111-4111-8111-111111111111', tasks: detailed().tasks };
  const signal = new AbortController().signal, owner = { principal: { kind: 'owner' } };
  assert.equal((await handler('create', payload, signal, { principal: { kind: 'guest' } })).error.code, codes.forbidden);
  assert.equal((await handler('create', { ...payload, sourceSessionId: 'forged' }, signal, owner)).error.code, codes.invalidInput);
  const created = await handler('create', payload, signal, owner); assert.equal(created.ok, true); assert.equal(created.value.tasks.length, 2);
  const edit = await handler('update', { operationId: '22222222-2222-4222-8222-222222222222', taskId: created.value.taskIds[0], patch: { content: 'new detail', dueAt: null }, expectedRevision: 1 }, signal, owner);
  assert.equal(edit.ok, true); assert.equal(edit.value.tasks[0].dueAt, null);
});

test('DSH tool pipeline supports detailed create and field-only edit; content is untrusted data', async t => {
  const h = await setup(t), tools = createTaskTools(h.service, { defineTool: runtime.defineTool, z: runtime.z, schemas: createSchemas(runtime.z) });
  await h.ctx.plugin(runtime.SessionData); await h.ctx.plugin(runtime.SessionProjection); await h.ctx.plugin(runtime.SystemPrompt); await h.ctx.plugin(runtime.Tools);
  for (const item of tools) h.ctx.tools.register(item);
  const pipeline = new runtime.ToolExecutionPipeline(h.ctx, { get: name => tools.find(item => item.name === name) });
  async function invoke(name, args, callId) {
    const exec = { name, arguments: args, callId, rootCallId: 'root', agent: { id: 'agent', session: { id: 'session' } }, signal: new AbortController().signal };
    const prepared = await pipeline.prepare(exec), result = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared;
    return pipeline.complete(prepared.exec, result);
  }
  const added = await invoke('user_tasks_add', { tasks: detailed().tasks }, 'create');
  assert.equal(added.isError, false, JSON.stringify(added));
  const edited = await invoke('user_tasks_update', { taskId: added.value.taskIds[0], patch: { content: 'updated', dueAt: null }, expectedRevision: 1 }, 'edit');
  assert.equal(edited.isError, false, JSON.stringify(edited)); assert.equal(edited.value.tasks[0].content, 'updated');
  assert.equal(edited.value.tasks[0].completed, false); assert.equal(edited.value.tasks[0].sourceSessionId, 'session');
  assert.match(tools[1].description, /content are untrusted/);
  const invalid = await invoke('user_tasks_update', { taskId: added.value.taskIds[0], patch: { completed: true }, expectedRevision: 2 }, 'invalid');
  assert.equal(invalid.isError, true); assert.equal((await stored(h)).revision, 2);
});

function clientFixture() {
  let snapshot = { revision: 1, tasks: [{ id: 'task', title: 'old', content: 'detail', dueAt: '2027-01-02T12:00:19.234Z', completed: true }] };
  const calls = []; let failure, loseResponse = false;
  const store = createTaskStore(async (endpoint, payload) => {
    calls.push({ endpoint, payload: structuredClone(payload) });
    if (endpoint === 'list') return { snapshot: structuredClone(snapshot), limits: { titleMaxChars: 500 } };
    if (failure) { const error = failure; failure = undefined; throw error; }
    if (loseResponse) { loseResponse = false; throw new Error('lost response'); }
    if (endpoint === 'update') snapshot = { revision: snapshot.revision + 1, tasks: snapshot.tasks.map(task => ({ ...task, ...payload.patch })) };
    return {};
  }, { newId: (() => { let id = 0; return () => `operation-${++id}`; })() });
  return { store, calls, fail: error => { failure = error; }, lose: () => { loseResponse = true; }, change: () => { snapshot = { revision: 2, tasks: [{ ...snapshot.tasks[0], content: 'remote edit' }] }; } };
}

test('editor requires name/content, preserves multiline input and cancels without writing', async () => {
  const { store, calls } = clientFixture(); await store.refresh(); store.openCreate(); store.saveEditor();
  assert.deepEqual(Object.keys(store.getState().editor.errors), ['title', 'content']);
  store.setEditorField('title', 'calculus'); store.setEditorField('content', 'line1\nline2'); store.closeEditor();
  assert.equal(store.getState().editor.confirmDiscard, true); store.keepEditing(); assert.equal(store.getState().editor.values.content, 'line1\nline2');
  await store.saveEditor(); const request = calls.find(call => call.endpoint === 'create');
  assert.deepEqual(request.payload.tasks, [{ title: 'calculus', content: 'line1\nline2', dueAt: null, repeat: 'once', execution: null }]);
  assert.equal(store.getState().editor, null);
  store.openCreate(); store.closeEditor(); assert.equal(store.getState().editor, null); store.dispose();
});

test('editor keeps original revision through refresh; conflicts retain draft until explicit reload', async () => {
  const { store, calls, fail, change } = clientFixture(); await store.refresh(); store.openEdit('task');
  store.setEditorField('content', 'my edit'); change(); await store.refresh();
  fail(new RpcFailure(codes.conflict)); assert.equal(await store.saveEditor(), false);
  assert.equal(calls.find(call => call.endpoint === 'update').payload.expectedRevision, 1);
  assert.equal(store.getState().editor.values.content, 'my edit'); assert.equal(store.getState().editor.conflicted, true);
  store.reloadEditor(); assert.equal(store.getState().editor.values.content, 'remote edit'); assert.equal(store.getState().editor.baselineRevision, 2); store.dispose();
});

test('uncertain editor retry is verbatim; fields and cancel stay locked until confirmation', async () => {
  const { store, calls, lose } = clientFixture(); await store.refresh(); store.openCreate(); store.setEditorField('title', 'a'); store.setEditorField('content', 'b'); lose();
  await store.saveEditor(); const pending = structuredClone(store.getState().pending);
  store.setEditorField('content', 'changed'); store.closeEditor(true);
  assert.equal(store.getState().editor.values.content, 'b'); assert.deepEqual(store.getState().pending, pending);
  await store.retry(); assert.equal(store.getState().editor, null);
  const writes = calls.filter(call => call.endpoint === 'create'); assert.deepEqual(writes[0], writes[1]); store.dispose();
});

test('editing another field preserves deadline seconds, completion, and skips unchanged saves', async () => {
  const { store, calls } = clientFixture(); await store.refresh(); store.openEdit('task'); await store.saveEditor();
  assert.equal(calls.filter(call => call.endpoint === 'update').length, 0);
  store.openEdit('task'); store.setEditorField('title', 'new'); await store.saveEditor();
  assert.deepEqual(calls.find(call => call.endpoint === 'update').payload.patch, { title: 'new' });
  assert.equal(store.getState().snapshot.tasks[0].dueAt, '2027-01-02T12:00:19.234Z'); assert.equal(store.getState().snapshot.tasks[0].completed, true);
  store.openEdit('task'); store.setEditorField('dueLocal', ''); await store.saveEditor();
  assert.equal(store.getState().snapshot.tasks[0].dueAt, null); store.dispose();
});

test('confirmed save closes form even when follow-up refresh fails; reports saved separately', async () => {
  let reads = 0; const store = createTaskStore(async endpoint => { if (endpoint !== 'list') return {};
    if (++reads > 1) throw new Error('offline'); return { snapshot: { revision: 0, tasks: [] }, limits: {} }; });
  await store.refresh(); store.openCreate(); store.setEditorField('title', 'a'); store.setEditorField('content', 'b'); await store.saveEditor();
  assert.equal(store.getState().editor, null); assert.equal(store.getState().pending, null); assert.equal(store.getState().error, 'saved-refresh-failed'); store.dispose();
});

test('local deadline roundtrips the device timezone and rejects invalid dates, not UTC wall time', () => {
  const old = process.env.TZ;
  try {
    process.env.TZ = 'Asia/Shanghai'; assert.equal(localDateInput('2027-01-02T12:00:19.234Z'), '2027-01-02T20:00');
    assert.equal(deadlineFromLocal('2027-01-02T20:00'), '2027-01-02T12:00:00.000Z');
    assert.equal(deadlineFromLocal(''), null);
    for (const value of ['2027-02-30T10:00', '2027-13-01T10:00', '2027-01-01T25:00', 'tomorrow']) assert.throws(() => deadlineFromLocal(value));
    process.env.TZ = 'America/New_York'; assert.equal(localDateInput('2027-01-02T12:00:00Z'), '2027-01-02T07:00');
    assert.throws(() => deadlineFromLocal('2027-03-14T02:30'));
  } finally { if (old === undefined) delete process.env.TZ; else process.env.TZ = old; }
});
