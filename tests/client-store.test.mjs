import test from 'node:test';
import assert from 'node:assert/strict';
import { createTaskStore } from '../src/client/store.mjs';
import { createRpcHandler } from '../src/host/rpc.mjs';
import { RpcFailure } from '../src/shared/rpc.mjs';
import { createSchemas } from '../src/shared/schemas.mjs';
import { codes } from '../src/shared/errors.mjs';
import { harness, stored, deferred, tool } from './harness.mjs';
import runtime from './runtime.cjs';

async function setup(t) {
  const h = await harness(); t.after(() => h.close());
  const handle = createRpcHandler(h.service, runtime.z, createSchemas(runtime.z));
  const behavior = { dropNextMutationResponse: false };
  const calls = [];
  const store = createTaskStore(async (endpoint, payload, signal) => {
    calls.push({ endpoint, payload: structuredClone(payload) });
    const result = await handle(endpoint, payload, signal, { principal: { kind: 'owner' } });
    if (endpoint !== 'list' && behavior.dropNextMutationResponse) {
      behavior.dropNextMutationResponse = false; throw new Error('lost HTTP response after commit');
    }
    if (!result.ok) throw new RpcFailure(result.error.code);
    return result.value;
  });
  t.after(() => store.dispose());
  await store.refresh();
  return { h, store, calls, behavior };
}

test('client saves and checks a task against the shared service, clearing draft only on success', async t => {
  const { h, store } = await setup(t);
  store.setDraft('  Complete exercise  '); await store.add();
  assert.equal(store.getState().draft, '');
  const task = store.getState().snapshot.tasks[0];
  await store.setCompleted(task.id, true);
  assert.equal((await stored(h)).tasks[0].completed, true);
  await store.setCompleted(task.id, false);
  assert.equal(store.getState().snapshot.tasks[0].completed, false);
});

test('uncertain saves keep input and retry the same operation ID without duplicate tasks', async t => {
  const { h, store, calls, behavior } = await setup(t);
  store.setDraft('one task'); behavior.dropNextMutationResponse = true;
  await store.add();
  const pending = structuredClone(store.getState().pending);
  assert.equal(store.getState().draft, 'one task');
  assert.equal((await stored(h)).tasks.length, 1);
  store.setDraft('cannot replace uncertain request');
  assert.equal(store.getState().draft, 'one task');
  await store.retry();
  assert.deepEqual(calls.filter(item => item.endpoint === 'add').map(item => item.payload.operationId), [pending.payload.operationId, pending.payload.operationId]);
  assert.equal(store.getState().pending, null);
  assert.equal(store.getState().snapshot.tasks.length, 1);
});

test('a stale checkbox refreshes on conflict and leaves actual completed state intact', async t => {
  const { h, store } = await setup(t);
  store.setDraft('task'); await store.add();
  const stale = store.getState().snapshot;
  await h.service.setCompleted({ requestId: 'external-tool', taskIds: [stale.tasks[0].id], completed: true, expectedRevision: stale.revision }, tool);
  await store.setCompleted(stale.tasks[0].id, true);
  assert.equal(store.getState().error, codes.conflict);
  assert.equal(store.getState().pending, null);
  assert.equal(store.getState().snapshot.tasks[0].completed, true);
  assert.equal((await stored(h)).revision, stale.revision + 1);
});

test('known write failure retains input, clears uncertainty and permits a new operation', async t => {
  const { h, store } = await setup(t);
  store.setDraft('keep this text'); h.faults.next = 'reject';
  await store.add();
  assert.equal(store.getState().error, codes.unavailable);
  assert.equal(store.getState().pending, null);
  assert.equal(store.getState().draft, 'keep this text');
  await store.add();
  assert.equal(store.getState().snapshot.tasks.length, 1);
});

test('slow reads cannot replace a newer revision; dispose prevents late state updates', async () => {
  const a = deferred(), b = deferred(); let call = 0;
  const store = createTaskStore(() => (++call === 1 ? a.promise : b.promise));
  const first = store.refresh(), second = store.refresh();
  b.resolve({ snapshot: { revision: 2, tasks: [] }, limits: {} }); await second;
  a.resolve({ snapshot: { revision: 1, tasks: [] }, limits: {} }); await first;
  assert.equal(store.getState().snapshot.revision, 2);
  store.dispose();
});

test('initial read failure is not represented as an empty task list', async () => {
  const store = createTaskStore(async () => { throw new Error('offline'); });
  await store.refresh();
  assert.equal(store.getState().snapshot, null);
  assert.equal(store.getState().error, 'read-failed');
  store.dispose();
});

test('confirmed save followed by failed list is distinguished from an unconfirmed write', async () => {
  let reads = 0, writes = 0;
  const store = createTaskStore(async endpoint => {
    if (endpoint === 'add') { writes++; return {}; }
    if (++reads === 2) throw new Error('list offline');
    return { snapshot: { revision: writes, tasks: [] }, limits: {} };
  });
  await store.refresh(); store.setDraft('saved'); await store.add();
  assert.equal(store.getState().error, 'saved-refresh-failed');
  assert.equal(store.getState().pending, null); assert.equal(store.getState().draft, '');
  await store.retry(); assert.equal(writes, 1); assert.equal(store.getState().error, null);
  store.dispose();
});
