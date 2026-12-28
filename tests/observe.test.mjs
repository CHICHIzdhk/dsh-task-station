import test from 'node:test';
import assert from 'node:assert/strict';
import { harness, stored, ui, tool, deferred } from './harness.mjs';
import runtime from './runtime.cjs';
import { createSchemas } from '../src/shared/schemas.mjs';
import { createRpcSchemas, OBSERVE_PATH } from '../src/shared/rpc.mjs';
import { createObserveHandler } from '../src/host/observe.mjs';
import { codes } from '../src/shared/errors.mjs';

async function setup(t) {
  const h = await harness(); t.after(() => h.close());
  return h;
}
const add = (h, requestId, titles = [requestId]) => h.service.addTasks({ requestId, titles }, ui);

test('observation includes initial snapshot, committed UI/tool changes and no private receipts', async t => {
  const h = await setup(t), stream = h.service.observe(); t.after(() => stream.return());
  assert.deepEqual((await stream.next()).value, { revision: 0, tasks: [] });
  const awaiting = stream.next();
  const created = await add(h, 'ui-add');
  const updated = (await awaiting).value;
  assert.equal(updated.revision, 1); assert.equal(updated.tasks[0].id, created.taskIds[0]);
  assert.equal('receipts' in updated, false);
  await h.service.setCompleted({ requestId: 'tool-check', taskIds: created.taskIds, completed: true, expectedRevision: 1 }, tool);
  assert.equal((await stream.next()).value.tasks[0].completed, true);
});

test('a write during initial consumption cannot fall into a subscription gap', async t => {
  const h = await setup(t), entered = deferred(), release = deferred();
  h.faults.beforeWrite = async () => { entered.resolve(); await release.promise; };
  const writing = add(h, 'during-subscribe'); await entered.promise;
  const stream = h.service.observe(); t.after(() => stream.return());
  assert.equal((await stream.next()).value.revision, 0);
  release.resolve(); await writing;
  assert.equal((await stream.next()).value.revision, 1);
});

test('slow observers retain only the latest snapshot; one consumer cannot mutate another', async t => {
  const h = await setup(t), slow = h.service.observe(), fast = h.service.observe();
  t.after(() => slow.return()); t.after(() => fast.return());
  for (let i = 0; i < 12; i++) { await add(h, `task-${i}`); assert.equal((await fast.next()).value.revision, i + 1); }
  const latest = (await slow.next()).value;
  assert.equal(latest.revision, 12); assert.equal(latest.tasks.length, 12);
  latest.tasks[0].title = 'tampered';
  assert.equal((await h.service.list()).tasks[0].title, 'task-0');
  // No older frames remain buffered: the next read resolves done only when cancelled.
  const pending = slow.next(); await slow.return(); assert.equal((await pending).done, true);
});

test('failed writes and receipt replay do not emit a new snapshot', async t => {
  const h = await setup(t), stream = h.service.observe(); t.after(() => stream.return());
  await stream.next(); await add(h, 'once'); await stream.next();
  h.faults.next = 'reject'; await assert.rejects(add(h, 'rejected'), { code: codes.unavailable });
  await add(h, 'once');
  const next = stream.next(); await stream.return(); assert.equal((await next).done, true);
  assert.equal((await stored(h)).revision, 1);
});

test('abort removes one observer; close settles other blocked readers and reopen succeeds', async t => {
  const h = await setup(t), abort = new AbortController();
  const a = h.service.observe({ signal: abort.signal }), b = h.service.observe();
  await a.next(); await b.next(); const aNext = a.next(), bNext = b.next();
  abort.abort(); assert.equal((await aNext).done, true);
  await add(h, 'still-live'); assert.equal((await bNext).value.revision, 1);
  const end = b.next(); await h.service.close(); assert.equal((await end).done, true);
  assert.throws(() => h.service.observe(), { code: codes.closed });
  await h.reopen(); const c = h.service.observe();
  assert.equal((await c.next()).value.revision, 1); await c.return();
  await assert.rejects(h.service.list({ signal: AbortSignal.abort() }), { code: codes.cancelled });
});

test('unknown storage state terminates observers without publishing uncertain data', async t => {
  const h = await setup(t), stream = h.service.observe(); await stream.next();
  const read = stream.next(); const rejection = assert.rejects(read, { code: codes.unknown });
  h.faults.next = 'unknown-after'; await assert.rejects(add(h, 'unknown'), { code: codes.unknown });
  await rejection; assert.throws(() => h.service.observe(), { code: codes.unknown });
  await h.reopen(); const recovered = h.service.observe();
  assert.equal((await recovered.next()).value.revision, 1); await recovered.return();
});

test('Fetch stream is pull driven, validates input, cancels blocked reads and closes on unload', async t => {
  const h = await setup(t), schemas = createSchemas(runtime.z), wire = createRpcSchemas(runtime.z, schemas);
  const handler = createObserveHandler(h.service, schemas), request = () => new Request(`http://localhost${OBSERVE_PATH}`);
  assert.equal(handler(new Request(`http://localhost${OBSERVE_PATH}?sourceSessionId=forged`)).status, 400);
  const response = handler(request()); assert.equal(response.status, 200);
  const reader = response.body.getReader(), decode = value => wire.observeFrame.parse(JSON.parse(new TextDecoder().decode(value)));
  assert.equal(decode((await reader.read()).value).snapshot.revision, 0);
  await add(h, 'one'); await add(h, 'two');
  assert.equal(decode((await reader.read()).value).snapshot.revision, 2);
  const pending = reader.read(); await reader.cancel(); assert.equal((await pending).done, true);
  const second = handler(request()).body.getReader(); await second.read();
  const ending = second.read(); await h.service.close(); assert.equal((await ending).done, true);
});

test('actual Connection exact Fetch rejects non-owner before handler entry and removes route on disposal', async t => {
  const h = await setup(t), schemas = createSchemas(runtime.z); let entries = 0;
  const plugin = h.ctx.plugin({ apply(ctx) {
    new runtime.ConnectionAuthentication(ctx);
    new runtime.HostConnectionService(ctx, []);
    ctx.effect(() => () => h.service.close());
    const handler = createObserveHandler(h.service, schemas);
    ctx.connection.fetch.register({ path: OBSERVE_PATH, methods: ['GET'], fetch(request) { entries++; return handler(request); } });
  } });
  await plugin;
  const carrier = h.ctx.connection.createSharedFetchHandler('/api');
  const guest = h.ctx.connection.createPeer({ principal: { kind: 'test-guest' } });
  const owner = h.ctx.connection.createPeer({ principal: { kind: 'owner' } });
  const request = () => new Request(`http://localhost${OBSERVE_PATH}`);
  assert.equal((await carrier.fetch(request(), guest)).status, 403); assert.equal(entries, 0);
  const response = await carrier.fetch(request(), owner); assert.equal(response.status, 200);
  const reader = response.body.getReader(); await reader.read(); const pending = reader.read();
  await plugin.dispose(); assert.equal((await pending).done, true);
  assert.equal((await carrier.fetch(request(), owner)).status, 404);
  assert.equal(entries, 1); await guest.dispose(); await owner.dispose();
});
