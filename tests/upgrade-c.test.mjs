import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { harness, stored, ui, tool, deferred } from './harness.mjs';
import runtime from './runtime.cjs';
import { createSessionCatalog } from '../src/host/sessions.mjs';
import { createSchemas } from '../src/shared/schemas.mjs';
import { createRpcSchemas, RpcFailure } from '../src/shared/rpc.mjs';
import { createRpcHandler } from '../src/host/rpc.mjs';
import { createTaskTools } from '../src/host/tools.mjs';
import { createTaskStore } from '../src/client/store.mjs';
import { codes } from '../src/shared/errors.mjs';
import { errorKey } from '../src/client/messages.mjs';
function fixture(count = 3) {
  const headers = Array.from({ length: count }, (_, i) => ({ id: `session-${i}`, cwd: '/synthetic', createdAt: i }));
  const archived = [], titles = new Map(headers.map((h, i) => [h.id, `Conversation ${i}`])); let reads = 0;
  const catalog = createSessionCatalog({
    sessionQuery: { async listSessions(signal, ids) { reads++; signal?.throwIfAborted(); return headers.filter(h => !ids || ids.has(h.id)).map(header => ({ header })); } },
    sessions: { get: () => undefined }, workspaceRegistry: { get archivedSessionIds() { return archived; } },
    sessionProjections: { getProjectionsFromCache(header, keys) { assert.deepEqual(keys, ['title']); return { values: { title: { title: titles.get(header.id) } } }; } },
  });
  return { catalog, headers, archived, titles, reads: () => reads };
}
async function setup(t) { const f = fixture(), h = await harness({ sessionCatalog: f.catalog }); t.after(() => h.close()); return { h, ...f }; }
const add = h => h.service.createTasks({ requestId: 'create', tasks: [{ title: 'Calculus', content: 'Practice' }] }, tool);
const input = (taskId, requestId = 'link', linkedSessionId = 'session-0', expectedRevision = 1) => ({ taskId, requestId, linkedSessionId, expectedRevision });

test('catalog reads only headers/title projections, filters private children and archives, and paginates', async () => {
  const f = fixture(105); f.archived.push('session-2');
  f.headers.push({ id: 'side', cwd: '/', origin: 'side' }, { id: 'sub', cwd: '/', origin: 'subagent' }, { id: 'no-directory' });
  const first = await f.catalog.choices({ query: '', offset: 0 });
  assert.equal(first.items.length, 100); assert.equal(first.hasMore, true);
  assert.equal(first.items[0].sessionId, 'session-104');
  const second = await f.catalog.choices({ query: '', offset: 100 }); assert.equal(second.items.length, 4); assert.equal(second.hasMore, false);
  const search = await f.catalog.choices({ query: 'CONVERSATION 103', offset: 0 }); assert.equal(search.items[0].sessionId, 'session-103');
  const info = await f.catalog.info(['session-2', 'absent', 'side', 'session-2']);
  assert.deepEqual(info.items.map(r => r.status), ['archived', 'missing', 'missing']);
  f.titles.set('session-0', 'renamed'); assert.equal((await f.catalog.info(['session-0'])).items[0].title, 'renamed');
  await assert.rejects(f.catalog.info(['session-0'], { signal: AbortSignal.abort() }), { code: codes.cancelled });
});

test('live title projection uses only title; missing cached title stays null, errors are not missing sessions', async () => {
  let live = true, fail = false;
  const c = createSessionCatalog({ sessionQuery: { async listSessions() { return [{ header: { id: 's', cwd: '/', createdAt: 1 } }]; } }, sessions: { get: () => live ? {} : undefined },
    workspaceRegistry: { archivedSessionIds: [] }, sessionProjections: { getProjections(_session, keys) { assert.deepEqual(keys, ['title']); return { values: { title: { title: 'live' } } }; },
      getProjectionsFromCache() { if (fail) throw new Error('cache unavailable'); return undefined; } } });
  assert.equal((await c.info(['s'])).items[0].title, 'live'); live = false; assert.equal((await c.info(['s'])).items[0].title, null);
  fail = true; await assert.rejects(c.info(['s']), /cache unavailable/);
});

test('link, replace and unlink preserve task identity, details, completion and original source', async t => {
  const { h } = await setup(t), a = await add(h), id = a.taskIds[0];
  await h.service.setCompleted({ requestId: 'done', taskIds: [id], completed: true, expectedRevision: 1 }, ui);
  const before = (await h.service.list()).tasks[0];
  const linked = await h.service.linkSession(input(id, 'first', 'session-0', 2), ui);
  assert.equal(linked.tasks[0].linkedSessionId, 'session-0'); assert.equal(linked.tasks[0].sourceSessionId, before.sourceSessionId);
  assert.equal(linked.tasks[0].completedAt, before.completedAt); assert.equal(linked.tasks[0].content, before.content);
  await h.service.linkSession(input(id, 'replace', 'session-1', 3), ui);
  assert.equal((await h.service.list()).tasks[0].linkedSessionId, 'session-1');
  await h.service.linkSession(input(id, 'unlink', null, 4), ui); await h.reopen();
  const task = (await h.service.list()).tasks[0]; assert.equal(task.linkedSessionId, null); assert.equal(task.completed, true); assert.equal(task.id, id);
});

test('denied target and failed links do not write or poison queue; revisions and identities are checked', async t => {
  const { h, archived } = await setup(t), a = await add(h), id = a.taskIds[0]; archived.push('session-1');
  const before = await stored(h);
  await assert.rejects(h.service.linkSession(input(id, 'missing', 'absent'), ui), { code: codes.sessionMissing });
  await assert.rejects(h.service.linkSession(input(id, 'archived', 'session-1'), ui), { code: codes.sessionArchived });
  await assert.rejects(h.service.linkSession({ ...input(id), sourceSessionId: 'forged' }, ui), { code: codes.invalidInput });
  await assert.rejects(h.service.linkSession(input(id, 'stale', null, 0), ui), { code: codes.conflict });
  h.faults.next = 'reject'; await assert.rejects(h.service.linkSession(input(id), ui), { code: codes.unavailable });
  assert.deepEqual(await stored(h), before); await h.service.linkSession(input(id), ui);
  assert.equal((await stored(h)).revision, 2);
});

test('receipt replay precedes session existence and revision checks; unknown commit replays once', async t => {
  const { h, headers, reads } = await setup(t), a = await add(h), req = input(a.taskIds[0]);
  h.faults.next = 'unknown-after'; await assert.rejects(h.service.linkSession(req, ui), { code: codes.unknown });
  headers.splice(0, 1); await h.reopen(); const before = reads();
  assert.equal((await h.service.linkSession(req, ui)).replayed, true); assert.equal(reads(), before);
  await assert.rejects(h.service.linkSession({ ...req, linkedSessionId: null }, ui), { code: codes.reused });
  assert.equal((await stored(h)).revision, 2); assert.equal((await stored(h)).tasks[0].linkedSessionId, 'session-0');
  await h.service.linkSession(input(a.taskIds[0], 'unlink-deleted', null, 2), ui);
});

test('concurrent edit and association use one queue, stale caller cannot overwrite either change', async t => {
  const { h } = await setup(t), a = await add(h), taskId = a.taskIds[0];
  const results = await Promise.allSettled([h.service.linkSession(input(taskId), ui), h.service.updateTask({ taskId, requestId: 'edit', expectedRevision: 1, patch: { content: 'changed' } }, tool)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, codes.conflict);
  const board = await stored(h); assert.equal(board.tasks.length, 1); assert.equal(board.revision, 2);
});

test('v3 migration adds null links to tasks and receipts, preserves old payloads/revision and replays create', async t => {
  const { h } = await setup(t), added = await add(h); await h.service.close();
  const doc = JSON.parse(await fs.readFile(h.file, 'utf8')); doc.unit.version = 3; const old = doc.tables.boards.default; old.formatVersion = 3;
  for (const task of [...old.tasks, ...old.receipts.flatMap(r => r.tasks)]) { delete task.linkedSessionId; delete task.repeat; delete task.cycle; delete task.execution; }
  for (const receipt of old.receipts) for (const task of receipt.normalizedPayload.tasks || []) delete task.repeat;
  await fs.writeFile(h.file, JSON.stringify(doc)); await h.reopen(); const current = await stored(h);
  assert.equal(current.formatVersion, 7); assert.equal(current.revision, old.revision);
  assert.deepEqual(current.tasks, old.tasks.map(t => ({ ...t, linkedSessionId: null, repeat: 'once', cycle: null, execution: null })));
  assert.deepEqual(current.receipts.map(r => r.normalizedPayload), old.receipts.map(r => r.normalizedPayload));
  const replay = await add(h); assert.equal(replay.replayed, true); assert.deepEqual(replay.taskIds, added.taskIds);
});

test('new RPCs owner gate before catalog reads; strict payloads, schemas and safe missing/archive codes', async t => {
  const { h, reads, archived } = await setup(t), schemas = createSchemas(runtime.z), wire = createRpcSchemas(runtime.z, schemas), rpc = createRpcHandler(h.service, runtime.z, schemas);
  const call = (method, args, kind = 'owner') => rpc(method, args, new AbortController().signal, { principal: { kind } });
  for (const method of ['sessions', 'sessionInfo', 'link']) assert.equal((await call(method, {}, 'guest')).error.code, codes.forbidden);
  assert.equal(reads(), 0);
  assert.equal((await call('sessions', { query: '', offset: 0, sourceSessionId: 'forged' })).error.code, codes.invalidInput);
  wire.sessionsOutput.parse((await call('sessions', { query: '', offset: 0 })).value);
  wire.sessionInfoOutput.parse((await call('sessionInfo', { sessionIds: ['missing'] })).value);
  const a = await add(h); archived.push('session-0');
  const response = await call('link', { operationId: '11111111-1111-4111-8111-111111111111', taskId: a.taskIds[0], linkedSessionId: 'session-0', expectedRevision: 1 });
  assert.equal(response.error.code, codes.sessionArchived); assert.equal(errorKey(response.error.code), 'sessionArchived');
  assert.equal(errorKey(codes.forbidden), 'forbidden'); assert.equal(errorKey(codes.sessionMissing), 'sessionMissing');
});

test('real DSH pipeline lists session choices, links and unlinks through the shared service', async t => {
  const { h } = await setup(t), a = await add(h), tools = createTaskTools(h.service, { defineTool: runtime.defineTool, z: runtime.z, schemas: createSchemas(runtime.z) });
  await h.ctx.plugin(runtime.SessionData); await h.ctx.plugin(runtime.SessionProjection); await h.ctx.plugin(runtime.SystemPrompt); await h.ctx.plugin(runtime.Tools);
  for (const item of tools) h.ctx.tools.register(item);
  const pipeline = new runtime.ToolExecutionPipeline(h.ctx, { get: name => tools.find(t => t.name === name) });
  async function invoke(name, args, callId) { const prepared = await pipeline.prepare({ name, arguments: args, callId, agent: { id: 'agent', session: { id: 'session' } }, signal: new AbortController().signal });
    return pipeline.complete(prepared.exec, prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared); }
  const listed = await invoke('user_task_sessions_list', { query: 'conversation 0' }, 'choices'); assert.equal(listed.isError, false, JSON.stringify(listed)); assert.equal(listed.value.items.length, 1);
  const linked = await invoke('user_tasks_link_session', { taskId: a.taskIds[0], linkedSessionId: 'session-0', expectedRevision: 1 }, 'link'); assert.equal(linked.isError, false, JSON.stringify(linked));
  assert.equal(linked.value.tasks[0].linkedSessionId, 'session-0'); assert.equal(linked.value.tasks[0].sourceSessionId, 'test-session');
  const unlinked = await invoke('user_tasks_link_session', { taskId: a.taskIds[0], linkedSessionId: null, expectedRevision: 2 }, 'unlink'); assert.equal(unlinked.isError, false, JSON.stringify(unlinked));
});

function clientFixture(options = {}) {
  let infoStatus = 'active', infoTitle = 'Name', failInfo, loseLink = false; const calls = [], navigated = [], restored = [];
  const store = createTaskStore(async (endpoint, args) => {
    calls.push({ endpoint, args: structuredClone(args) });
    if (endpoint === 'list') return { snapshot: { revision: 1, tasks: [{ id: 'task', title: 'Task', content: 'Text', dueAt: null, linkedSessionId: 'session-0' }] }, limits: {} };
    if (endpoint === 'sessionInfo') { if (failInfo) throw failInfo; return { items: [{ sessionId: 'session-0', title: infoTitle, status: infoStatus }] }; }
    if (endpoint === 'sessions') return { items: [{ sessionId: 'session-1', title: 'Other', status: 'active' }], hasMore: false };
    if (loseLink) { loseLink = false; throw new Error('lost response'); } return {};
  }, { newId: () => 'same-operation', navigateSession: id => { navigated.push(id); options.onNavigate?.(() => { infoStatus = 'missing'; }); }, restoreTaskPanel: id => restored.push(id) });
  return { store, calls, navigated, restored, status: value => { infoStatus = value; }, title: value => { infoTitle = value; }, fail: value => { failInfo = value; }, lose: () => { loseLink = true; } };
}

test('picker links once with captured revision; uncertain retries retain exact identity and lock changes', async () => {
  const f = clientFixture(); await f.store.refresh(); await f.store.openLinkPicker('task'); f.lose(); await f.store.linkSession('task', 'session-1');
  assert.ok(f.store.getState().pending); f.store.closeLinkPicker(); assert.ok(f.store.getState().picker);
  await f.store.retry(); assert.equal(f.store.getState().picker, null);
  const writes = f.calls.filter(c => c.endpoint === 'link'); assert.deepEqual(writes[0], writes[1]); assert.equal(writes[0].args.expectedRevision, 1); f.store.dispose();
});

test('late picker responses cannot resurrect a closed selector', async () => {
  const pending = deferred(), store = createTaskStore(async endpoint => endpoint === 'list' ? { snapshot: { revision: 0, tasks: [] }, limits: {} } : pending.promise);
  await store.refresh(); const load = store.openLinkPicker('task'); store.closeLinkPicker(); pending.resolve({ items: [], hasMore: false }); await load;
  assert.equal(store.getState().picker, null); store.dispose();
});

test('navigation checks deleted/archive before revealing; auth errors remain auth errors', async () => {
  for (const [status, code] of [['missing', codes.sessionMissing], ['archived', codes.sessionArchived]]) {
    const f = clientFixture(); await f.store.refresh(); f.status(status); await f.store.openLinked('task');
    assert.equal(f.store.getState().error, code); assert.deepEqual(f.navigated, []); f.store.dispose();
  }
  const f = clientFixture(); await f.store.refresh(); f.fail(new RpcFailure(codes.authRequired)); await f.store.openLinked('task');
  assert.equal(f.store.getState().error, codes.authRequired); assert.deepEqual(f.navigated, []); f.store.dispose();
});

test('delete racing navigation restores task panel; healthy navigation keeps correct target', async () => {
  const f = clientFixture({ onNavigate: remove => remove() }); await f.store.refresh(); await f.store.openLinked('task');
  assert.deepEqual(f.restored, ['session-0']); assert.equal(f.store.getState().error, codes.sessionMissing); f.store.dispose();
  const good = clientFixture(); await good.store.refresh(); await good.store.openLinked('task'); assert.deepEqual(good.navigated, ['session-0']); assert.deepEqual(good.restored, []); good.store.dispose();
});

test('renamed titles refresh without rewriting links; failed metadata reads retain prior title and association', async () => {
  const f = clientFixture(); await f.store.refresh(); f.store.setView('all'); await f.store.refreshLinks(); f.title('Renamed'); await f.store.refreshLinks();
  assert.equal(f.store.getState().linkedSessions['session-0'].title, 'Renamed'); f.fail(new RpcFailure(codes.forbidden)); await f.store.refreshLinks();
  assert.equal(f.store.getState().linkedSessions['session-0'].title, 'Renamed'); assert.equal(f.store.getState().snapshot.tasks[0].linkedSessionId, 'session-0'); assert.equal(f.store.getState().linkedError, codes.forbidden); f.store.dispose();
});

test('picker conflict requires explicit reload; new search resets pagination rather than mixing results', async () => {
  let revision = 1, reject = true; const requests = [];
  const store = createTaskStore(async (endpoint, args) => {
    if (endpoint === 'list') return { snapshot: { revision, tasks: [{ id: 'task', linkedSessionId: null, repeat: 'once', cycle: null }] }, limits: {} };
    if (endpoint === 'sessions') { requests.push(structuredClone(args)); return { items: [{ sessionId: 's', title: 'Title', status: 'active' }], hasMore: true }; }
    if (reject) { reject = false; revision = 2; throw new RpcFailure(codes.conflict); } return {};
  });
  await store.refresh(); await store.openLinkPicker('task'); await store.moreSessions(); assert.equal(requests[1].offset, 1);
  store.setSessionQuery('new'); await store.searchSessions(); assert.deepEqual(requests[2], { query: 'new', offset: 0 });
  await store.linkSession('task', 's'); assert.equal(store.getState().picker.conflicted, true); assert.equal(store.getState().picker.baselineRevision, 1);
  await store.reloadLinkPicker(); assert.equal(store.getState().picker.conflicted, false); assert.equal(store.getState().picker.baselineRevision, 2);
  await store.linkSession('task', 's'); assert.equal(store.getState().picker, null); store.dispose();
});
