import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { harness, stored, ui, tool } from './harness.mjs';
import runtime from './runtime.cjs';
import { createSchemas } from '../src/shared/schemas.mjs';
import { codes } from '../src/shared/errors.mjs';
import { createRpcHandler } from '../src/host/rpc.mjs';
import { createDiagnostic, formatDiagnostic, httpFailure, transportFailure } from '../src/shared/diagnostics.mjs';
import { errorKey, messages } from '../src/client/messages.mjs';
import { createTaskStore } from '../src/client/store.mjs';
import { PLUGIN_VERSION } from '../src/shared/version.mjs';

async function setup(t) { const h = await harness(); t.after(() => h.close()); return h; }
async function legacyFile(h) {
  const added = await h.service.addTasks({ requestId: 'v1-add', titles: ['existing', 'second'] }, tool);
  const done = await h.service.setCompleted({ requestId: 'v1-done', taskIds: [added.taskIds[0]], completed: true, expectedRevision: 1 }, ui);
  await h.service.close();
  const doc = JSON.parse(await fs.readFile(h.file, 'utf8'));
  doc.unit.version = 1; const board = doc.tables.boards.default; delete board.formatVersion;
  for (const task of [...board.tasks, ...board.receipts.flatMap(r => r.tasks)]) { delete task.content; delete task.dueAt; delete task.linkedSessionId; delete task.repeat; delete task.cycle; delete task.execution; }
  const bytes = JSON.stringify(doc); await fs.writeFile(h.file, bytes);
  return { bytes, board, added, done };
}

test('v1 migration preserves IDs/state/timestamps/revision/provenance and replayed receipts', async t => {
  const h = await setup(t); const old = await legacyFile(h); const writes = h.faults.writes;
  await h.reopen(); const board = await stored(h);
  assert.equal(board.formatVersion, 7); assert.equal(board.revision, 2); assert.equal(h.faults.writes, writes + 1);
  for (let i = 0; i < board.tasks.length; i++) assert.deepEqual(board.tasks[i], { ...old.board.tasks[i], content: '', dueAt: null, linkedSessionId: null, repeat: 'once', cycle: null, execution: null });
  assert.deepEqual(board.receipts.map(r => r.normalizedPayload), old.board.receipts.map(r => r.normalizedPayload));
  const replay = await h.service.addTasks({ requestId: 'v1-add', titles: ['existing', 'second'] }, tool);
  assert.deepEqual({ ...replay, replayed: false }, old.added);
  const done = await h.service.setCompleted({ requestId: 'v1-done', taskIds: [old.added.taskIds[0]], completed: true, expectedRevision: 1 }, ui);
  assert.deepEqual({ ...done, replayed: false }, old.done);
  assert.equal((await stored(h)).revision, 2);
  await h.reopen(); assert.equal(h.faults.writes, writes + 1);
});

test('rejected migration does not clear original data and releases the Domain for retry', async t => {
  const h = await setup(t); const old = await legacyFile(h);
  h.faults.next = 'reject'; await assert.rejects(h.reopen(), { code: codes.migration });
  assert.deepEqual((await stored(h)), old.board);
  await h.reopen(); assert.equal((await stored(h)).tasks.length, 2);
  assert.equal((await stored(h)).formatVersion, 7);
});

test('unknown migration outcome can be reopened without duplicating tasks or receipts', async t => {
  const h = await setup(t); await legacyFile(h); h.faults.next = 'unknown-after';
  await assert.rejects(h.reopen(), { code: codes.migration });
  await h.reopen(); const board = await stored(h);
  assert.equal(board.tasks.length, 2); assert.equal(board.receipts.length, 2); assert.equal(board.revision, 2);
});

test('downgrade requires the saved v1 backup, rather than only loading the old decoder', async t => {
  const h = await setup(t); const old = await legacyFile(h); await h.reopen(); await h.service.close();
  const schemas = createSchemas(runtime.z);
  const v1 = runtime.defineDomain({ name: 'user_task_station', version: 1, tables: { boards: runtime.domainTable(schemas.legacyBoard) } });
  await assert.rejects(h.facility.open(v1));
  await fs.writeFile(h.file, old.bytes);
  const original = await h.facility.open(v1); assert.equal(original.table('boards').get('default').revision, 2); await original.close();
});

test('editing is atomic, replayable and does not change completion, identity or source session', async t => {
  const h = await setup(t); const a = await h.service.addTasks({ requestId: 'add', titles: ['old'] }, tool);
  await h.service.setCompleted({ requestId: 'done', taskIds: a.taskIds, completed: true, expectedRevision: 1 }, ui);
  const before = (await stored(h)).tasks[0];
  const input = { requestId: 'edit', taskId: before.id, patch: { title: ' new ', content: '120分钟集训', dueAt: '2027-01-01T20:00:00+08:00' }, expectedRevision: 2 };
  const changed = await h.service.updateTask(input, ui);
  assert.equal(changed.tasks[0].title, 'new'); assert.equal(changed.tasks[0].content, '120分钟集训');
  assert.equal(changed.tasks[0].dueAt, '2027-01-01T12:00:00.000Z'); assert.equal(changed.tasks[0].completedAt, before.completedAt);
  assert.equal(changed.tasks[0].sourceSessionId, before.sourceSessionId); assert.equal(changed.tasks[0].createdAt, before.createdAt);
  const replay = await h.service.updateTask({ ...input, patch: { dueAt: '2027-01-01T12:00:00Z', content: input.patch.content, title: 'new' } }, ui);
  assert.equal(replay.replayed, true); assert.equal((await stored(h)).revision, 3);
  await assert.rejects(h.service.updateTask({ ...input, patch: { content: 'other' } }, ui), { code: codes.reused });
  await assert.rejects(h.service.updateTask({ ...input, requestId: 'stale' }, ui), { code: codes.conflict });
  await h.reopen(); assert.equal((await h.service.list()).tasks[0].content, '120分钟集训');
});

test('invalid edits, forged identity and failed writes cannot partially update a task', async t => {
  const h = await setup(t); const a = await h.service.addTasks({ requestId: 'a', titles: ['old'] }, ui);
  const input = { requestId: 'edit', taskId: a.taskIds[0], expectedRevision: 1 };
  const before = await stored(h);
  for (const patch of [{}, { dueAt: 'tomorrow' }, { title: '  ' }, { content: 'x'.repeat(5001) }, { completed: true }, { sourceSessionId: 'forged' }]) {
    await assert.rejects(h.service.updateTask({ ...input, patch }, ui), { code: codes.invalidInput });
  }
  await assert.rejects(h.service.updateTask({ ...input, taskId: 'missing', patch: { title: 'new' } }, ui), { code: codes.notFound });
  h.faults.next = 'reject'; await assert.rejects(h.service.updateTask({ ...input, patch: { title: 'new', content: 'text' } }, ui), { code: codes.unavailable });
  assert.deepEqual(await stored(h), before);
  await h.service.updateTask({ ...input, patch: { title: 'new' } }, ui);
  assert.equal((await stored(h)).revision, 2);
});

test('historical edit receipt does not become unreadable when input title limits are lowered', async t => {
  const h = await setup(t); const a = await h.service.addTasks({ requestId: 'a', titles: ['old'] }, ui);
  await h.service.updateTask({ requestId: 'edit', taskId: a.taskIds[0], patch: { title: 'a longer name' }, expectedRevision: 1 }, ui);
  await h.service.close(); const { openTaskStation } = await import('../src/host/service.mjs');
  const small = await openTaskStation({ ...h.options, config: { titleMaxChars: 2 } });
  try { assert.equal((await small.list()).tasks[0].title, 'a longer name'); } finally { await small.close(); }
});

test('unknown Host errors return safe diagnostics without exposing messages, causes or request contents', async () => {
  const secret = 'sk-FAKE-credential-and-private-task'; const schemas = createSchemas(runtime.z);
  const handle = createRpcHandler({ async list() { throw new Error(secret, { cause: new Error('Cookie: secret') }); } }, runtime.z, schemas);
  const result = await handle('list', {}, new AbortController().signal, { principal: { kind: 'owner' } });
  assert.equal(result.error.code, codes.unexpected);
  assert.ok(result.error.details.diagnostic.errorId);
  assert.equal(JSON.stringify(result).includes(secret), false);
  assert.equal(JSON.stringify(result).includes('Cookie:'), false);
  assert.equal(messages.zh[errorKey(result.error.code)], '未知错误，请复制日志信息，向agent求助！');
});

test('diagnostic copy whitelist excludes hostile server fields and raw credential-bearing errors', () => {
  const secret = 'sk-FAKE-secret-token';
  const diagnostic = createDiagnostic({ code: secret, message: secret, cause: { secret }, diagnostic: { errorId: secret, time: secret, stack: secret, apiKey: secret } }, { operation: secret });
  const text = formatDiagnostic({ ...diagnostic, apiKey: secret, stack: secret }, { revision: 7, sync: secret });
  assert.equal(text.includes(secret), false); assert.equal(text.includes('undefined'), false);
  assert.ok(text.includes(PLUGIN_VERSION)); assert.ok(text.includes('列表版本: 7'));
});

test('401/403/404 are separated from missing task and unknown error text', () => {
  assert.equal(errorKey(httpFailure(401).code), 'auth'); assert.equal(errorKey(httpFailure(403).code), 'forbidden');
  assert.equal(errorKey(httpFailure(404).code), 'unavailable');
  assert.equal(errorKey(codes.notFound), 'missing'); assert.equal(errorKey('something-unexpected'), 'unexpected');
  assert.equal(transportFailure(new Error('request HTTP 401')).code, codes.authRequired);
  assert.equal(transportFailure(new TypeError('failed to fetch secret')).code, codes.connection);
});

test('store retains a safe diagnostic while preserving uncertain input and operation identity', async () => {
  const store = createTaskStore(async endpoint => { if (endpoint === 'list') return { snapshot: { revision: 0, tasks: [] }, limits: {} }; throw new Error('sk-FAKE-secret'); });
  await store.refresh(); store.setDraft('private task'); await store.add();
  assert.ok(store.getState().pending); assert.equal(store.getState().draft, 'private task');
  const copy = formatDiagnostic(store.getState().diagnostic, { revision: 0, sync: 'live' });
  assert.equal(copy.includes('sk-FAKE-secret'), false); assert.equal(copy.includes('private task'), false);
  store.dispose();
});
