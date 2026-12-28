import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { harness, stored, ui, tool, deferred } from './harness.mjs';
import { codes } from '../src/shared/errors.mjs';
import { toolIdentity, uiIdentity } from '../src/host/identity.mjs';
import { openTaskStation, samePayload } from '../src/host/service.mjs';

async function withHarness(t, options) {
  const h = await harness(options);
  t.after(() => h.close());
  return h;
}
const rejects = (promise, code) => assert.rejects(promise, error => error.code === code);

test('initializes only missing records; adds literal titles and returns no receipts', async t => {
  const h = await withHarness(t);
  assert.deepEqual(await h.service.list(), { revision: 0, tasks: [] });
  const result = await h.service.addTasks({ requestId: 'add', titles: ['  矩阵复习  ', '<script>literal</script>'] }, tool);
  assert.equal(result.tasks[0].title, '矩阵复习');
  assert.equal(result.tasks[1].title, '<script>literal</script>');
  assert.equal(result.tasks[0].createdBy, 'assistant');
  assert.equal(result.tasks[0].sourceSessionId, 'test-session');
  assert.equal(result.committedRevision, 1);
  assert.equal(Object.hasOwn(result, 'receipts'), false);
  assert.equal(Object.hasOwn(await h.service.list(), 'receipts'), false);
  result.tasks[0].title = 'caller mutation';
  const snapshot = await h.service.list(); snapshot.tasks[0].completed = true;
  assert.equal((await h.service.list()).tasks[0].title, '矩阵复习');
  assert.equal((await h.service.list()).tasks[0].completed, false);
  assert.deepEqual((await stored(h)).tasks, (await h.service.list()).tasks);
});

test('concurrent different additions both survive; duplicate titles remain legal', async t => {
  const h = await withHarness(t);
  const [a, b] = await Promise.all(['a', 'b'].map(requestId => h.service.addTasks({ requestId, titles: ['same'] }, ui)));
  const saved = await stored(h);
  assert.equal(saved.revision, 2);
  assert.equal(saved.tasks.length, 2);
  assert.deepEqual(new Set(saved.tasks.map(item => item.id)), new Set([...a.taskIds, ...b.taskIds]));
  assert.deepEqual(saved.tasks.map(item => item.title), ['same', 'same']);
});

test('same request arriving concurrently commits once; restart retains deduplication', async t => {
  const h = await withHarness(t);
  const input = { requestId: 'once', titles: ['one'] };
  const writes = h.faults.writes;
  const results = await Promise.all(Array.from({ length: 12 }, () => h.service.addTasks(input, ui)));
  assert.equal(results.filter(item => !item.replayed).length, 1);
  assert.equal(new Set(results.flatMap(item => item.taskIds)).size, 1);
  assert.equal(h.faults.writes, writes + 1);
  await h.reopen();
  const replay = await h.service.addTasks(input, ui);
  assert.equal(replay.replayed, true);
  assert.equal((await stored(h)).receipts.length, 1);
  assert.equal((await h.service.list()).tasks.length, 1);
});

test('normalization preserves title order, canonicalizes targets and rejects changed identities', async t => {
  const h = await withHarness(t);
  const a = await h.service.addTasks({ requestId: 'a', titles: [' A ', 'B'] }, ui);
  assert.equal((await h.service.addTasks({ requestId: 'a', titles: ['A', 'B'] }, ui)).replayed, true);
  await rejects(h.service.addTasks({ requestId: 'a', titles: ['B', 'A'] }, ui), codes.reused);
  await rejects(h.service.addTasks({ requestId: 'a', titles: ['A', 'B'] }, tool), codes.reused);
  const input = { requestId: 'done', taskIds: a.taskIds, completed: true, expectedRevision: 1 };
  await h.service.setCompleted(input, ui);
  const replay = await h.service.setCompleted({ ...input, taskIds: [...a.taskIds].reverse().concat(a.taskIds[0]) }, ui);
  assert.equal(replay.replayed, true);
  await rejects(h.service.setCompleted({ ...input, completed: false }, ui), codes.reused);
  await rejects(h.service.setCompleted({ ...input, expectedRevision: 2 }, ui), codes.reused);
  await rejects(h.service.addTasks({ requestId: 'done', titles: ['x'] }, ui), codes.reused);
});

test('manual and AI completion share state; no-op does not replace task timestamps', async t => {
  const h = await withHarness(t);
  const added = await h.service.addTasks({ requestId: 'a', titles: ['first', 'second'] }, ui);
  const done = await h.service.setCompleted({ requestId: 'd1', taskIds: added.taskIds, completed: true, expectedRevision: 1 }, tool);
  assert.ok(done.tasks.every(item => item.completed && item.completedAt && item.updatedBy === 'assistant'));
  const again = await h.service.setCompleted({ requestId: 'd2', taskIds: added.taskIds, completed: true, expectedRevision: 2 }, ui);
  assert.deepEqual(again.tasks, done.tasks);
  assert.equal(again.committedRevision, 3);
  const restored = await h.service.setCompleted({ requestId: 'undo', taskIds: [added.taskIds[0]], completed: false, expectedRevision: 3 }, ui);
  assert.equal(restored.tasks[0].completedAt, null);
  assert.equal(restored.tasks[0].updatedBy, 'user');
  await h.reopen();
  assert.deepEqual((await h.service.list()).tasks.map(item => item.completed), [false, true]);
});

test('successful completion replays before stale revision check, even after unrelated writes', async t => {
  const h = await withHarness(t);
  const added = await h.service.addTasks({ requestId: 'a', titles: ['task'] }, ui);
  const input = { requestId: 'done', taskIds: added.taskIds, completed: true, expectedRevision: 1 };
  const first = await h.service.setCompleted(input, tool);
  await h.service.addTasks({ requestId: 'other', titles: ['other'] }, ui);
  const replay = await h.service.setCompleted(input, tool);
  assert.deepEqual({ ...replay, replayed: false }, first);
  assert.equal(replay.committedRevision, 2);
  assert.equal((await h.service.list()).revision, 3);
});

test('conflicting UI and AI updates do not lose either task', async t => {
  const h = await withHarness(t);
  const added = await h.service.addTasks({ requestId: 'a', titles: ['one', 'two'] }, ui);
  const outcomes = await Promise.allSettled(added.taskIds.map((id, i) => h.service.setCompleted({ requestId: `c${i}`, taskIds: [id], completed: true, expectedRevision: 1 }, i ? tool : ui)));
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.find(item => item.status === 'rejected').reason.code, codes.conflict);
  const snapshot = await h.service.list();
  assert.equal(snapshot.tasks.length, 2);
  assert.equal(snapshot.tasks.filter(item => item.completed).length, 1);
  const remaining = snapshot.tasks.find(item => !item.completed);
  await h.service.setCompleted({ requestId: 'retry-new-decision', taskIds: [remaining.id], completed: true, expectedRevision: snapshot.revision }, tool);
  assert.ok((await stored(h)).tasks.every(item => item.completed));
});

test('bad batch, unknown IDs and limits reject atomically; queue survives each failure', async t => {
  const h = await withHarness(t, { config: { titleMaxChars: 3, maxBatchSize: 2, maxTasks: 2 } });
  await rejects(h.service.addTasks({ requestId: 'bad', titles: ['ok', '  '] }, ui), codes.invalidInput);
  await rejects(h.service.addTasks({ requestId: 'long', titles: ['four'] }, ui), codes.invalidInput);
  await rejects(h.service.addTasks({ requestId: 'batch', titles: ['a', 'b', 'c'] }, ui), codes.invalidInput);
  const added = await h.service.addTasks({ requestId: 'ok', titles: ['a', 'b'] }, ui);
  const before = await stored(h);
  await rejects(h.service.addTasks({ requestId: 'full', titles: ['c'] }, ui), codes.capacity);
  await rejects(h.service.setCompleted({ requestId: 'missing', taskIds: [added.taskIds[0], 'missing'], completed: true, expectedRevision: 1 }, tool), codes.notFound);
  assert.deepEqual(await stored(h), before);
  await h.service.setCompleted({ requestId: 'valid', taskIds: added.taskIds, completed: true, expectedRevision: 1 }, tool);
  assert.equal((await stored(h)).revision, 2);
});

test('durable write failures do not mutate memory/disk/receipts, and same-key retry works', async t => {
  const h = await withHarness(t);
  const added = await h.service.addTasks({ requestId: 'a', titles: ['task'] }, ui);
  for (const [operation, input] of [
    ['addTasks', { requestId: 'failed-add', titles: ['new'] }],
    ['setCompleted', { requestId: 'failed-done', taskIds: added.taskIds, completed: true, expectedRevision: 2 }],
  ]) {
    const before = await stored(h);
    const beforeBytes = await fs.readFile(h.file, 'utf8');
    h.faults.next = 'reject';
    await rejects(h.service[operation](input, tool), codes.unavailable);
    assert.deepEqual(await stored(h), before);
    assert.equal(await fs.readFile(h.file, 'utf8'), beforeBytes);
    assert.deepEqual(await h.service.list(), { revision: before.revision, tasks: before.tasks });
    await h.service[operation](input, tool);
    assert.equal((await stored(h)).revision, before.revision + 1);
  }
});

test('unknown durable outcome quarantines reads/writes until close and reopen', async t => {
  const h = await withHarness(t);
  const input = { requestId: 'uncertain', titles: ['committed before lost completion'] };
  h.faults.next = 'unknown-after';
  await rejects(h.service.addTasks(input, ui), codes.unknown);
  await rejects(h.service.list(), codes.unknown);
  await rejects(h.service.addTasks({ requestId: 'blocked', titles: ['no'] }, ui), codes.unknown);
  assert.equal((await stored(h)).tasks.length, 1);
  await h.reopen();
  assert.equal((await h.service.addTasks(input, ui)).replayed, true);
  assert.equal((await h.service.list()).tasks.length, 1);
});

test('initialization respects an existing empty board and lowering input limits preserves old records', async t => {
  const h = await withHarness(t);
  await h.service.close();
  const document = JSON.parse(await fs.readFile(h.file, 'utf8'));
  document.tables.boards.default = { revision: 7, tasks: [], receipts: [] };
  await fs.writeFile(h.file, JSON.stringify(document));
  await h.reopen();
  assert.deepEqual(await h.service.list(), { revision: 7, tasks: [] });
  await h.service.addTasks({ requestId: 'a', titles: ['a long title'] }, ui);
  await h.service.close();
  const other = await openTaskStation({ ...h.options, config: { titleMaxChars: 2 } });
  try { assert.equal((await other.list()).tasks[0].title, 'a long title'); }
  finally { await other.close(); }
});

test('corrupt and future-version storage stays unchanged when opening fails', async t => {
  const h = await withHarness(t);
  await h.service.close();
  const original = JSON.parse(await fs.readFile(h.file, 'utf8'));
  for (const text of ['{bad JSON', JSON.stringify({ ...original, unit: { ...original.unit, version: 99 } }), JSON.stringify({ ...original, tables: { boards: { default: { revision: 0, tasks: [{}], receipts: [] } } } })]) {
    await fs.writeFile(h.file, text);
    await assert.rejects(openTaskStation(h.options));
    assert.equal(await fs.readFile(h.file, 'utf8'), text);
  }
  await fs.writeFile(h.file, JSON.stringify(original));
  await h.reopen();
});

test('failed first materialization closes its domain and permits a clean retry', async t => {
  const h = await withHarness(t);
  await h.service.close();
  const document = JSON.parse(await fs.readFile(h.file, 'utf8'));
  document.tables.boards = {};
  const bytes = JSON.stringify(document);
  await fs.writeFile(h.file, bytes);
  h.faults.next = 'reject';
  await rejects(openTaskStation(h.options), codes.unavailable);
  assert.equal(await fs.readFile(h.file, 'utf8'), bytes);
  await h.reopen();
  assert.deepEqual(await h.service.list(), { revision: 0, tasks: [] });
});

test('unknown-before-write recovery does not invent a successful receipt', async t => {
  const h = await withHarness(t);
  const before = await fs.readFile(h.file, 'utf8');
  const input = { requestId: 'uncertain-before', titles: ['retry after recovery'] };
  h.faults.next = 'unknown-before';
  await rejects(h.service.addTasks(input, tool), codes.unknown);
  assert.equal(await fs.readFile(h.file, 'utf8'), before);
  await rejects(h.service.list(), codes.unknown);
  await h.reopen();
  assert.equal((await h.service.addTasks(input, tool)).replayed, false);
  assert.equal((await stored(h)).receipts.length, 1);
});

test('aborted queued operations do not write; abort after commit does not report failure', async t => {
  const h = await withHarness(t);
  const start = deferred(), release = deferred();
  h.faults.beforeWrite = async () => { start.resolve(); await release.promise; };
  const first = h.service.addTasks({ requestId: 'first', titles: ['first'] }, ui);
  await start.promise;
  const cancel = new AbortController();
  const next = h.service.addTasks({ requestId: 'cancelled', titles: ['not written'] }, ui, { signal: cancel.signal });
  const rejected = rejects(next, codes.cancelled);
  cancel.abort(); release.resolve();
  await first; await rejected;
  h.faults.beforeWrite = undefined;
  const after = new AbortController(); h.faults.afterWrite = () => after.abort();
  const committed = await h.service.addTasks({ requestId: 'committed', titles: ['saved'] }, ui, { signal: after.signal });
  assert.equal(committed.replayed, false);
  assert.deepEqual((await stored(h)).tasks.map(item => item.title), ['first', 'saved']);
});

test('close drains accepted operations, refuses new requests, and releases domain for reopen', async t => {
  const h = await withHarness(t);
  const started = deferred(), release = deferred();
  h.faults.beforeWrite = async () => { started.resolve(); await release.promise; };
  const accepted = h.service.addTasks({ requestId: 'before-close', titles: ['kept'] }, ui);
  await started.promise;
  const closing = h.service.close();
  await rejects(h.service.addTasks({ requestId: 'too-late', titles: ['no'] }, ui), codes.closed);
  release.resolve(); await accepted; await closing;
  h.faults.beforeWrite = undefined;
  await h.reopen();
  assert.deepEqual((await h.service.list()).tasks.map(item => item.title), ['kept']);
});

test('trusted tool keys use leaf call identity and cannot collide with UI keys', () => {
  const exec = callId => ({ callId, rootCallId: 'root', agent: { session: { id: 'session' } } });
  const a = toolIdentity('add', exec('a'));
  assert.deepEqual(toolIdentity('add', exec('a')), a);
  assert.notEqual(toolIdentity('add', exec('b')).requestId, a.requestId);
  assert.notEqual(toolIdentity('done', exec('a')).requestId, a.requestId);
  assert.notEqual(uiIdentity(a.requestId).requestId, a.requestId);
  assert.deepEqual(a.actor, { actorScope: 'tool', sourceSessionId: 'session' });
  for (const missing of [undefined, {}, { agent: {} }, { agent: { session: {} } }]) {
    assert.throws(() => toolIdentity('add', missing), error => error.code === codes.invalidInput);
  }
});

test('open errors are mapped and preserve the underlying cause', async t => {
  const h = await withHarness(t);
  await assert.rejects(openTaskStation(h.options), error => error.code === codes.unavailable && error.cause.code === 'already-open');
  await h.service.close();
  const original = await fs.readFile(h.file, 'utf8');
  await fs.writeFile(h.file, '{invalid');
  await assert.rejects(openTaskStation(h.options), error => error.code === codes.unavailable && error.cause.code === 'malformed-medium');
  await fs.writeFile(h.file, original);
  await h.reopen();
});

test('payload equality ignores property order and UI cannot claim a source session', async t => {
  assert.equal(samePayload({ operation: 'add', titles: ['x'] }, { titles: ['x'], operation: 'add' }), true);
  assert.equal(samePayload({ operation: 'set-completed', taskIds: ['a'], completed: true, expectedRevision: 1 },
    { expectedRevision: 1, completed: true, taskIds: ['a'], operation: 'set-completed' }), true);
  const h = await withHarness(t);
  await rejects(h.service.addTasks({ requestId: 'bad-ui', titles: ['x'] }, { actorScope: 'ui', sourceSessionId: 'forged' }), codes.invalidInput);
});
