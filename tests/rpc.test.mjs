import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { harness, stored } from './harness.mjs';
import runtime from './runtime.cjs';
import { createSchemas } from '../src/shared/schemas.mjs';
import { createRpcSchemas } from '../src/shared/rpc.mjs';
import { createRpcHandler } from '../src/host/rpc.mjs';
import { codes } from '../src/shared/errors.mjs';

test('Connection adapter rejects non-owner before any read or mutation', async () => {
  const unreachable = new Proxy({}, { get() { throw new Error('service must not be reached'); } });
  const handle = createRpcHandler(unreachable, runtime.z, createSchemas(runtime.z));
  for (const endpoint of ['list', 'add', 'complete']) {
    const result = await handle(endpoint, {}, new AbortController().signal, { principal: { kind: 'test-guest' } });
    assert.equal(result.error.code, 'task-station/forbidden');
  }
});

test('Connection payloads reject actor/source identity, preserve idempotency and return valid outputs', async t => {
  const h = await harness(); t.after(() => h.close());
  const schemas = createSchemas(runtime.z), wire = createRpcSchemas(runtime.z, schemas);
  const handle = createRpcHandler(h.service, runtime.z, schemas);
  const call = (endpoint, payload) => handle(endpoint, payload, new AbortController().signal, { principal: { kind: 'owner' } });
  const payload = { operationId: randomUUID(), titles: ['UI task'] };
  for (const extra of [{ actorScope: 'tool' }, { sourceSessionId: 'forged' }, { requestId: 'forged' }]) {
    assert.equal((await call('add', { ...payload, ...extra })).error.code, codes.invalidInput);
  }
  assert.equal((await call('__proto__', {})).error.code, codes.invalidInput);
  const first = await call('add', payload), second = await call('add', payload);
  assert.equal(first.ok, true); assert.equal(second.value.replayed, true);
  wire.mutationOutput.parse(first.value);
  const list = wire.listOutput.parse((await call('list', {})).value);
  assert.equal(list.snapshot.tasks[0].createdBy, 'user');
  assert.equal(Object.hasOwn(list.snapshot.tasks[0], 'sourceSessionId'), false);
  assert.equal(Object.hasOwn(list.snapshot, 'receipts'), false);
  const completed = await call('complete', { operationId: randomUUID(), taskIds: first.value.taskIds, completed: true, expectedRevision: list.snapshot.revision });
  assert.equal(completed.ok, true);
  assert.equal((await stored(h)).tasks[0].completed, true);
  assert.equal((await call('complete', { operationId: randomUUID(), taskIds: first.value.taskIds, completed: false, expectedRevision: 0 })).error.code, codes.conflict);
});
