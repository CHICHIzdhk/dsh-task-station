import test from 'node:test';
import assert from 'node:assert/strict';
import { feedbackFor } from '../src/client/feedback.mjs';
import { mountDialog } from '../src/client/dialog.mjs';
import { codes } from '../src/shared/errors.mjs';
import { messages } from '../src/client/messages.mjs';
import { createTaskStore } from '../src/client/store.mjs';
import { RpcFailure } from '../src/shared/rpc.mjs';

test('quarantined storage outcome gives restart guidance even with a pending mutation and never offers a blind retry', () => {
  for (const pending of [null, { endpoint: 'delete' }]) {
    const f = feedbackFor(codes.unknown, pending); assert.equal(f.message, 'recovery'); assert.equal(f.retry, false);
    assert.match(messages.zh[f.message], /重启/); assert.match(messages.zh[f.message], /删除/);
  }
});
test('unknown errors keep the requested agent-help message and retain uncertainty guidance', () => {
  for (const error of [codes.unexpected, 'unrecognized-private-error']) {
    const f = feedbackFor(error, { endpoint: 'update' }); assert.equal(f.message, 'unexpected'); assert.equal(f.hint, 'uncertain'); assert.equal(f.action, 'checkOperation');
    assert.equal(messages.zh[f.message], '未知错误，请复制日志信息，向agent求助！');
  }
});
test('uncertain create/update/delete uses the same operation action; committed operation with failed read only offers refresh', () => {
  for (const endpoint of ['create', 'update', 'delete', 'complete', 'link']) {
    const f = feedbackFor(codes.connection, { endpoint }); assert.equal(f.message, 'uncertain'); assert.equal(f.action, 'checkOperation'); assert.equal(f.retry, true);
  }
  const f = feedbackFor('saved-refresh-failed', null); assert.equal(f.message, 'savedRefreshFailed'); assert.equal(f.action, 'refresh');
  assert.match(messages.zh[f.message], /操作已完成/); assert.doesNotMatch(messages.zh[f.message], /已保存/);
});
test('missing/archived conversation, HTTP auth, permission, task conflict and cancellation remain distinct', () => {
  for (const [code, key] of [[codes.sessionMissing, 'sessionMissing'], [codes.sessionArchived, 'sessionArchived'], [codes.authRequired, 'auth'], [codes.forbidden, 'forbidden'], [codes.serviceUnavailable, 'unavailable'], [codes.notFound, 'missing'], [codes.conflict, 'conflict'], [codes.cancelled, 'cancelled']]) {
    assert.equal(feedbackFor(code, null).message, key);
  }
  for (const locale of Object.values(messages)) for (const code of Object.values(codes)) {
    const f = feedbackFor(code, null); assert.ok(locale[f.message]); assert.ok(locale[f.action]);
  }
});
test('dialog closes before restoring a connected opener without scrolling and skips detached openers', () => {
  const calls = [], opener = { isConnected: true, focus(options) { calls.push(['focus', options]); } };
  const dialog = { showModal() { calls.push('open'); }, close() { calls.push('close'); } };
  const cleanup = mountDialog(dialog, { activeElement: opener }); cleanup();
  assert.deepEqual(calls, ['open', 'close', ['focus', { preventScroll: true }]]);
  calls.length = 0; opener.isConnected = false; mountDialog(dialog, { activeElement: opener })(); assert.deepEqual(calls, ['open', 'close']);
});
test('quarantine feedback preserves pending deletion identity and prevents dismissing confirmation', async () => {
  const payloads = []; let fail = true; const snapshot = { revision: 1, tasks: [{ id: 'target', title: 'Target', content: 'Text', repeat: 'once' }] };
  const store = createTaskStore(async (endpoint, payload) => {
    if (endpoint === 'list') return { snapshot, limits: {} };
    payloads.push(structuredClone(payload)); if (fail) throw new RpcFailure(codes.unknown); return {};
  }, { newId: () => '11111111-1111-4111-8111-111111111111' });
  await store.refresh(); store.openDelete('target'); await store.confirmDelete(); const s = store.getState();
  assert.equal(feedbackFor(s.error, s.pending).retry, false); assert.ok(s.pending); store.closeDelete(); assert.ok(store.getState().deletion);
  fail = false; await store.retry(); assert.deepEqual(payloads[0], payloads[1]); store.dispose();
});

for (const failRefresh of [false, true]) test(`successful editor closure and enabled opener are published together (refresh failure=${failRefresh})`, async () => {
  let committed = false, release;
  const wait = new Promise(resolve => { release = resolve; });
  const snapshot = { revision: 1, tasks: [{ id: 'a', title: 'Original', content: 'Text', repeat: 'once', dueAt: null, execution: null }] };
  const store = createTaskStore(async endpoint => {
    if (endpoint === 'list') {
      if (committed) { await wait; if (failRefresh) throw new Error('Read failed'); }
      return { snapshot, limits: {} };
    }
    committed = true; return {};
  });
  await store.refresh(); store.openEdit('a'); store.setEditorField('content', 'New text');
  const states = []; const unsubscribe = store.subscribe(() => states.push(store.getState()));
  const result = store.saveEditor(); await new Promise(resolve => setImmediate(resolve));
  assert.ok(store.getState().editor); assert.equal(store.getState().busy, true); // Still locked while the post-commit read is pending.
  release(); assert.equal(await result, true);
  assert.equal(store.getState().editor, null); assert.equal(store.getState().busy, false);
  assert.ok(states.filter(state => state.editor === null).every(state => state.busy === false));
  assert.equal(store.getState().error, failRefresh ? 'saved-refresh-failed' : null);
  unsubscribe(); store.dispose();
});
