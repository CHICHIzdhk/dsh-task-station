import test from 'node:test';
import assert from 'node:assert/strict';
import runtime from './runtime.cjs';
import { createSchemas } from '../src/shared/schemas.mjs';
import { createRpcSchemas } from '../src/shared/rpc.mjs';
import { consumeSnapshots, watchSnapshots, abortableDelay } from '../src/client/observe.mjs';
import { createTaskStore } from '../src/client/store.mjs';
import { deferred } from './harness.mjs';
const schema = createRpcSchemas(runtime.z, createSchemas(runtime.z)).observeFrame;
const limits = { titleMaxChars: 500, maxBatchSize: 50, maxTasks: 5000 };
const value = revision => ({ snapshot: { revision, tasks: [] }, limits });
const frame = revision => JSON.stringify({ type: 'snapshot', ...value(revision) }) + '\n';
const response = chunks => new Response(new ReadableStream({ start(c) { for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk)); c.close(); } }), { headers: { 'content-type': 'application/x-ndjson' } });

test('NDJSON accepts split and coalesced frames; invalid or truncated data is rejected', async () => {
  const received = [], text = frame(1) + frame(2);
  await consumeSnapshots(response([text.slice(0, 7), text.slice(7)]), schema, item => received.push(item.snapshot.revision), new AbortController().signal);
  assert.deepEqual(received, [1, 2]);
  for (const text of ['{}\n', frame(1).trim(), '{invalid}\n', frame(1).replace('"tasks":[]', '"tasks":[],"receipts":[]')]) {
    await assert.rejects(consumeSnapshots(response([text]), schema, () => {}, new AbortController().signal), { terminal: true });
  }
  await assert.rejects(consumeSnapshots(response(['xxxxxxxx']), schema, () => {}, new AbortController().signal, 4), { terminal: true });
});

test('aborting a pending stream read cancels its reader', async () => {
  let cancelled = false;
  const abort = new AbortController(), entered = deferred();
  const res = new Response(new ReadableStream({ pull() { entered.resolve(); }, cancel() { cancelled = true; } }), { headers: { 'content-type': 'application/x-ndjson' } });
  const reading = consumeSnapshots(res, schema, () => {}, abort.signal);
  await entered.promise; abort.abort(); await reading; assert.equal(cancelled, true);
});

test('EOF/network reconnect uses capped backoff, stops after five retries, and does not reset on each initial frame', async () => {
  let opens = 0; const waits = [], received = [], statuses = [];
  await watchSnapshots({ open: async () => { opens++; return response([frame(opens)]); }, frameSchema: schema,
    onSnapshot: value => received.push(value.snapshot.revision), onStatus: status => statuses.push(status), signal: new AbortController().signal,
    wait: async ms => { waits.push(ms); }, now: () => 0 });
  assert.equal(opens, 6); assert.deepEqual(waits, [500, 1000, 2000, 4000, 8000]);
  assert.equal(received.length, 6); assert.equal(statuses.at(-1), 'stopped');
});

test('permission and protocol errors do not retry; abort interrupts reconnect delay', async () => {
  for (const res of [new Response('forbidden', { status: 403 }), response(['{}\n'])]) {
    let opens = 0;
    await watchSnapshots({ open: async () => { opens++; return res; }, frameSchema: schema, onSnapshot() {}, onStatus() {}, signal: new AbortController().signal });
    assert.equal(opens, 1);
  }
  const abort = new AbortController(), delayed = deferred(); let opens = 0;
  const done = watchSnapshots({ open: async () => { opens++; throw new Error('offline'); }, frameSchema: schema, onSnapshot() {}, onStatus() {}, signal: abort.signal,
    wait: async (_ms, signal) => { delayed.resolve(); await abortableDelay(10000, signal); } });
  await delayed.promise; abort.abort(); await done; assert.equal(opens, 1);
});

test('store observation rejects old revisions and preserves drafts/pending; navigation and disposal abort subscriptions', async () => {
  const sessions = [], list = deferred();
  const store = createTaskStore(async endpoint => { if (endpoint === 'list') return list.promise; throw new Error('lost response'); }, {
    observe: async options => { sessions.push(options); },
  });
  const leave = store.activate(); await Promise.resolve(); await Promise.resolve();
  sessions[0].onSnapshot(value(3)); store.setDraft('keep');
  await store.add(); const pending = store.getState().pending;
  sessions[0].onSnapshot(value(4));
  assert.equal(store.getState().draft, 'keep'); assert.deepEqual(store.getState().pending, pending);
  sessions[0].onSnapshot(value(2)); list.resolve(value(1)); await Promise.resolve(); await Promise.resolve();
  assert.equal(store.getState().snapshot.revision, 4);
  leave(); assert.equal(sessions[0].signal.aborted, true);
  const returnToPage = store.activate(); await Promise.resolve(); await Promise.resolve();
  assert.equal(sessions.length, 2);
  sessions[0].onSnapshot(value(99)); assert.equal(store.getState().snapshot.revision, 4);
  store.dispose(); assert.equal(sessions[1].signal.aborted, true); returnToPage();
});

test('rejected responses release their body rather than retaining an observation connection', async () => {
  for (const init of [{ status: 403 }, { headers: { 'content-type': 'text/plain' } }]) {
    let cancelled = false;
    const res = new Response(new ReadableStream({ cancel() { cancelled = true; } }), init);
    await assert.rejects(consumeSnapshots(res, schema, () => {}, new AbortController().signal));
    assert.equal(cancelled, true);
  }
});
