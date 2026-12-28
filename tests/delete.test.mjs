import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { harness, stored, ui, tool } from './harness.mjs';
import runtime from './runtime.cjs';
import { createSchemas } from '../src/shared/schemas.mjs';
import { createRpcHandler } from '../src/host/rpc.mjs';
import { createRpcSchemas, RpcFailure } from '../src/shared/rpc.mjs';
import { createTaskTools } from '../src/host/tools.mjs';
import { createTaskStore } from '../src/client/store.mjs';
import { codes } from '../src/shared/errors.mjs';
import { DAY_MS, nextCycleAt } from '../src/shared/recurrence.mjs';
const owner = { principal: { kind: 'owner' } };
const opId = '11111111-1111-4111-8111-111111111111';
const clock = () => { let time = Date.parse('2027-01-03T03:00:00Z'); return { now: () => time, set: n => { time = n; }, setTimeout: () => 1, clearTimeout() {} }; };
async function setup(t, options) { const h = await harness(options); t.after(() => h.close()); return h; }
async function seed(h) { return h.service.createTasks({ requestId: 'create', tasks: [{ title: 'Target', content: 'Details' }, { title: 'Keep', content: 'Unchanged' }] }, tool); }
const deletion = (taskId, expectedRevision = 1, requestId = 'delete') => ({ taskId, expectedRevision, requestId, confirmed: true });
const context = (callId = 'delete', session = 'session') => ({ callId, agent: { id: 'agent', session: { id: session } }, signal: new AbortController().signal });

test('deletion removes exactly the selected task, preserves linked conversation, and persists after reopen', async t => {
  let checks = 0; const h = await setup(t, { sessionCatalog: { async requireActive() { checks++; } } }); const a = await seed(h);
  await h.service.linkSession({ requestId: 'link', taskId: a.taskIds[0], linkedSessionId: 'conversation', expectedRevision: 1 }, ui);
  await h.service.setCompleted({ requestId: 'done', taskIds: [a.taskIds[0]], completed: true, expectedRevision: 2 }, ui);
  const before = await stored(h), result = await h.service.deleteTask(deletion(a.taskIds[0], 3), ui);
  assert.equal(result.operation, 'delete'); assert.equal(result.committedRevision, 4); assert.equal(result.tasks[0].linkedSessionId, 'conversation');
  assert.equal(result.tasks[0].completed, true); assert.equal(checks, 1); // Delete never asks the catalog to mutate a conversation.
  const after = await stored(h); assert.deepEqual(after.tasks, [before.tasks[1]]); assert.deepEqual(after.receipts.slice(0, -1), before.receipts);
  assert.deepEqual(after.receipts.at(-1).tasks, [before.tasks[0]]); await h.reopen(); assert.deepEqual((await h.service.list()).tasks, after.tasks);
});

test('delete replay precedes missing target/revision checks, rejects reused identity and never resurrects through old create replay', async t => {
  const h = await setup(t), a = await seed(h), input = deletion(a.taskIds[0]);
  const result = await h.service.deleteTask(input, ui); await h.reopen(); const writes = h.faults.writes;
  assert.deepEqual(await h.service.deleteTask(input, ui), { ...result, replayed: true }); assert.equal(h.faults.writes, writes);
  for (const changed of [{ taskId: a.taskIds[1] }, { expectedRevision: 2 }]) await assert.rejects(h.service.deleteTask({ ...input, ...changed }, ui), { code: codes.reused });
  await assert.rejects(h.service.deleteTask(input, tool), { code: codes.reused });
  await seed(h); assert.deepEqual((await h.service.list()).tasks.map(t => t.id), [a.taskIds[1]]);
});

test('explicit confirmation, actual ID, strict identity and latest revision are required', async t => {
  const h = await setup(t), a = await seed(h); const input = deletion(a.taskIds[0]);
  for (const extra of [{ confirmed: false }, { confirmed: undefined }, { taskId: '' }, { actor: 'user' }, { taskIds: a.taskIds }]) {
    await assert.rejects(h.service.deleteTask({ ...input, ...extra }, ui), { code: codes.invalidInput });
  }
  await assert.rejects(h.service.deleteTask({ ...input, expectedRevision: 0 }, ui), { code: codes.conflict });
  await assert.rejects(h.service.deleteTask({ ...input, taskId: 'missing' }, ui), { code: codes.notFound });
  assert.equal((await stored(h)).revision, 1); assert.equal((await stored(h)).tasks.length, 2);
});

test('recurring deletion stops future cycles and a stale cycle revision is rejected', async t => {
  const c = clock(), h = await setup(t, { clock: c });
  const a = await h.service.createTasks({ requestId: 'cycle', tasks: [{ title: 'Daily', content: 'Words', repeat: '1d' }] }, ui);
  c.set(Date.parse(nextCycleAt(a.tasks[0]))); await assert.rejects(h.service.deleteTask(deletion(a.taskIds[0]), ui), { code: codes.conflict });
  let list = await h.service.list(); assert.equal(list.revision, 2); assert.equal(list.tasks.length, 1);
  await h.service.deleteTask(deletion(a.taskIds[0], 2), ui); c.set(c.now() + 10 * DAY_MS); list = await h.service.list();
  assert.equal(list.tasks.length, 0); assert.equal(list.revision, 3); await h.reopen(); assert.equal((await h.service.list()).tasks.length, 0);
});

test('failed delete is atomic and does not poison subsequent queue jobs', async t => {
  const h = await setup(t), a = await seed(h), before = await stored(h); h.faults.next = 'reject';
  await assert.rejects(h.service.deleteTask(deletion(a.taskIds[0]), ui), { code: codes.unavailable }); assert.deepEqual(await stored(h), before);
  await h.service.updateTask({ requestId: 'edit', taskId: a.taskIds[1], expectedRevision: 1, patch: { title: 'Edited' } }, ui);
  await h.service.deleteTask(deletion(a.taskIds[0], 2, 'retry'), ui); assert.equal((await h.service.list()).tasks[0].title, 'Edited');
});

for (const fault of ['unknown-before', 'unknown-after']) test(`uncertain delete ${fault} replays or commits once after reopening`, async t => {
  const h = await setup(t), a = await seed(h), input = deletion(a.taskIds[0]); h.faults.next = fault;
  await assert.rejects(h.service.deleteTask(input, ui), { code: codes.unknown });
  await assert.rejects(h.service.list(), { code: codes.unknown }); await h.reopen();
  const result = await h.service.deleteTask(input, ui); assert.equal(result.replayed, fault === 'unknown-after');
  assert.equal((await stored(h)).revision, 2); assert.equal((await stored(h)).tasks.length, 1);
  assert.equal((await stored(h)).receipts.filter(r => r.operation === 'delete').length, 1);
});

test('observer publishes committed removal, but never failed deletion or replay', async t => {
  const h = await setup(t), a = await seed(h), controller = new AbortController(), stream = h.service.observe({ signal: controller.signal });
  t.after(() => controller.abort()); assert.equal((await stream.next()).value.tasks.length, 2);
  const input = deletion(a.taskIds[0]); await h.service.deleteTask(input, ui);
  const frame = (await stream.next()).value; assert.equal(frame.revision, 2); assert.deepEqual(frame.tasks.map(t => t.id), [a.taskIds[1]]);
  assert.equal('receipts' in frame, false); await h.service.deleteTask(input, ui);
  h.faults.next = 'reject'; await assert.rejects(h.service.deleteTask(deletion(a.taskIds[1], 2, 'second'), ui));
  controller.abort(); assert.equal((await stream.next()).done, true);
});

test('concurrent UI deletion and tool edit cannot overwrite each other', async t => {
  const h = await setup(t), a = await seed(h);
  const results = await Promise.allSettled([h.service.deleteTask(deletion(a.taskIds[0]), ui), h.service.updateTask({ requestId: 'edit', taskId: a.taskIds[0], expectedRevision: 1, patch: { content: 'New content' } }, tool)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1); assert.equal(results.find(r => r.status === 'rejected').reason.code, codes.conflict);
  assert.deepEqual((await h.service.list()).tasks, [a.tasks[1]]);
});

async function v6Fixture(h) {
  await seed(h); await h.service.close(); const doc = JSON.parse(await fs.readFile(h.file, 'utf8'));
  doc.unit.version = 6; doc.tables.boards.default.formatVersion = 6; createSchemas(runtime.z).v6Board.parse(doc.tables.boards.default);
  const bytes = JSON.stringify(doc); await fs.writeFile(h.file, bytes); return { bytes, board: structuredClone(doc.tables.boards.default) };
}
test('v6→v7 migration retains tasks, receipts and revision; old v6 reader refuses new format', async t => {
  const h = await setup(t), before = await v6Fixture(h); await h.reopen();
  assert.deepEqual(await stored(h), { ...before.board, formatVersion: 7 }); await h.service.close();
  const spec = runtime.defineDomain({ name: 'user_task_station', version: 6, tables: { boards: runtime.domainTable(createSchemas(runtime.z).v6Board) } });
  await assert.rejects(h.facility.open(spec)); await fs.writeFile(h.file, before.bytes); const original = await h.facility.open(spec);
  assert.deepEqual(original.table('boards').get('default'), before.board); await original.close();
});
test('v6 migration rejection keeps original board and releases writer for retry', async t => {
  const h = await setup(t), before = await v6Fixture(h); h.faults.next = 'reject';
  await assert.rejects(h.reopen(), { code: codes.migration }); assert.deepEqual(await stored(h), before.board);
  await h.reopen(); assert.deepEqual(await stored(h), { ...before.board, formatVersion: 7 });
});

test('delete RPC enforces owner, strict payload and unified mutation result contract', async t => {
  const h = await setup(t), a = await seed(h), schemas = createSchemas(runtime.z), rpc = createRpcHandler(h.service, runtime.z, schemas);
  const input = { operationId: opId, taskId: a.taskIds[0], expectedRevision: 1, confirmed: true };
  assert.equal((await rpc('delete', input, undefined, { principal: { kind: 'guest' } })).error.code, 'task-station/forbidden');
  for (const bad of [{ confirmed: false }, { sourceSessionId: 'fake' }, { requestId: 'fake' }]) assert.equal((await rpc('delete', { ...input, ...bad }, undefined, owner)).error.code, codes.invalidInput);
  const result = await rpc('delete', input, undefined, owner); assert.equal(result.ok, true); createRpcSchemas(runtime.z, schemas).mutationOutput.parse(result.value);
  assert.equal((await rpc('delete', input, undefined, owner)).value.replayed, true); assert.equal((await h.service.list()).tasks.length, 1);
});

test('real DSH delete tool pipeline validates, renders, deduplicates and rejects missing/forged identities', async t => {
  const h = await setup(t), a = await seed(h), tools = createTaskTools(h.service, { defineTool: runtime.defineTool, z: runtime.z, schemas: createSchemas(runtime.z) });
  for (const plugin of [runtime.SessionData, runtime.SessionProjection, runtime.SystemPrompt, runtime.Tools]) await h.ctx.plugin(plugin);
  tools.forEach(tool => h.ctx.tools.register(tool)); const pipeline = new runtime.ToolExecutionPipeline(h.ctx, { get: name => tools.find(t => t.name === name) });
  const tool = tools.find(t => t.name === 'user_tasks_delete'), input = { taskId: a.taskIds[0], expectedRevision: 1, confirmed: true };
  await assert.rejects(tool.execute({ ...input, confirmed: false }, context()), { code: 'INVALID_ARGS' });
  for (const bad of [{ actor: 'user' }, { requestId: 'fake' }]) await assert.rejects(tool.execute({ ...input, ...bad }, context()), { code: codes.invalidInput });
  await assert.rejects(tool.execute(input, {}), { code: codes.invalidInput }); await assert.rejects(tool.execute(input, { ...context(), signal: AbortSignal.abort() }), { code: codes.cancelled });
  const prepared = await pipeline.prepare({ ...context(), name: tool.name, arguments: input });
  const result = await pipeline.complete(prepared.exec, prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared);
  assert.equal(result.isError, false, JSON.stringify(result)); assert.deepEqual(JSON.parse(result.content[0].text), result.value); assert.equal(result.value.operation, 'delete');
  assert.equal((await tool.execute(input, context())).replayed, true); assert.equal((await h.service.list()).tasks.length, 1);
});

function client(snapshot, rpc) { let current = snapshot; const calls = [];
 const store = createTaskStore(async (endpoint, args) => { calls.push({ endpoint, args: structuredClone(args) }); if (endpoint === 'list') return { snapshot: current, limits: {} }; if (endpoint === 'sessionInfo') return { items: [] }; return rpc(endpoint, args, value => { current = value; }); }, { newId: () => opId });
 return { store, calls, set: value => { current = value; } };
}
const simpleTasks = [{ id: 'a', title: 'Original', content: 'First', repeat: 'once' }, { id: 'b', title: 'Keep', content: 'Text', repeat: 'once' }];
test('UI opening/cancelling deletion never writes, preserves target and blocks other forms/navigation', async () => {
  const c = client({ revision: 1, tasks: simpleTasks }, () => { throw new Error('Unexpected write'); }); await c.store.refresh(); c.store.openDelete('a');
  assert.equal(c.store.getState().view, 'all'); assert.equal(c.store.setView('today'), false); c.store.openCreate(); assert.equal(c.store.getState().editor, null);
  c.store.closeDelete(); assert.equal(c.store.getState().deletion, null); assert.ok(c.calls.every(c => c.endpoint === 'list')); c.store.dispose();
});
test('UI never silently confirms a changed snapshot; reload reviews new target/revision first', async () => {
  const c = client({ revision: 1, tasks: simpleTasks }, (_endpoint, _args, set) => { set({ revision: 3, tasks: [simpleTasks[1]] }); }); await c.store.refresh(); c.store.openDelete('a');
  c.set({ revision: 2, tasks: [{ ...simpleTasks[0], content: 'Edited elsewhere' }, simpleTasks[1]] }); await c.store.refresh(); await c.store.confirmDelete();
  assert.equal(c.store.getState().deletion.task.content, 'First'); assert.equal(c.store.getState().deletion.conflicted, true); assert.ok(!c.calls.some(c => c.endpoint === 'delete'));
  c.store.reloadDelete(); assert.equal(c.store.getState().deletion.task.content, 'Edited elsewhere'); await c.store.confirmDelete();
  assert.equal(c.calls.find(c => c.endpoint === 'delete').args.expectedRevision, 2); assert.equal(c.store.getState().deletion, null); c.store.dispose();
});
test('uncertain UI delete locks confirmation, retains operation ID and retries verbatim after target disappeared', async () => {
  let count = 0; const c = client({ revision: 1, tasks: simpleTasks }, (_endpoint, _args, set) => { set({ revision: 2, tasks: [simpleTasks[1]] }); if (!count++) throw new Error('Lost reply'); });
  await c.store.refresh(); c.store.openDelete('a'); await c.store.confirmDelete(); c.store.closeDelete(); assert.ok(c.store.getState().deletion);
  assert.equal(c.store.setView('today'), false); await c.store.refresh(); await c.store.retry();
  const writes = c.calls.filter(c => c.endpoint === 'delete'); assert.equal(writes.length, 2); assert.deepEqual(writes[0].args, writes[1].args);
  assert.equal(c.store.getState().deletion, null); assert.deepEqual(c.store.getState().snapshot.tasks.map(t => t.id), ['b']); c.store.dispose();
});
test('Host conflict retains delete dialog and requires review; confirmed deletion with failed refresh has separate feedback', async () => {
  let failRead = false, reject = true; const c = client({ revision: 1, tasks: simpleTasks }, (_endpoint, _args, set) => { if (reject) throw new RpcFailure(codes.conflict); set({ revision: 2, tasks: [] }); });
  await c.store.refresh(); c.store.openDelete('a'); await c.store.confirmDelete(); assert.equal(c.store.getState().deletion.conflicted, true); assert.equal(c.store.getState().pending, null);
  c.store.reloadDelete(); reject = false; await c.store.confirmDelete(); assert.equal(c.store.getState().deletion, null); c.store.dispose();
  const s = createTaskStore(async endpoint => { if (endpoint === 'list') { if (failRead) throw new Error('Read failed'); return { snapshot: { revision: 1, tasks: simpleTasks }, limits: {} }; } failRead = true; return {}; });
  await s.refresh(); s.openDelete('a'); await s.confirmDelete(); assert.equal(s.getState().deletion, null); assert.equal(s.getState().pending, null); assert.equal(s.getState().error, 'saved-refresh-failed'); s.dispose();
});
