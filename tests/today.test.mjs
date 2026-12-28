import test from 'node:test';
import assert from 'node:assert/strict';
import { projectToday, createTodayClock } from '../src/client/today.mjs';
import { createTaskStore } from '../src/client/store.mjs';
import { beijingMidnight, DAY_MS, cycleKey } from '../src/shared/recurrence.mjs';
import { harness, ui } from './harness.mjs';
import runtime from './runtime.cjs';
import { createSchemas } from '../src/shared/schemas.mjs';
import { createRpcHandler } from '../src/host/rpc.mjs';
import { RpcFailure } from '../src/shared/rpc.mjs';
const now = Date.parse('2027-01-03T03:00:00Z'), start = beijingMidnight(now);
const once = (id, dueAt, completed = false) => ({ id, title: id, content: 'Text', repeat: 'once', cycle: null, execution: null, dueAt, completed });
function recurring(id, repeat, execution, { index = 0, anchor = start, completed = false } = {}) {
  return { id, title: id, content: 'Text', repeat, execution, completed, dueAt: null,
    cycle: { id: `rule-${id}`, anchorAt: new Date(anchor).toISOString(), index, dueOffsetMs: null } };
}
const ids = rows => rows.map(task => task.id);

test('today includes only today deadlines, keeps unscheduled/future/past-completed tasks out, and folds past unfinished', () => {
  const tasks = [once('future', new Date(start + DAY_MS).toISOString()), once('no-date', null), once('past-done', new Date(start - 1).toISOString(), true),
    once('overdue', new Date(start - DAY_MS).toISOString()), once('today-done', new Date(start).toISOString(), true), once('today-late', new Date(start + DAY_MS - 1).toISOString())];
  const result = projectToday(tasks, now);
  assert.deepEqual(ids(result.today), ['today-done', 'today-late']); assert.deepEqual(ids(result.overdue), ['overdue']); assert.equal(tasks.length, 6);
});

test('scheduled tasks sort by time, all flexible tasks follow them in original order, including completed weekly free tasks', () => {
  const tasks = [recurring('free-week', '7d', { mode: 'free' }, { completed: true }), recurring('late', '1d', { mode: 'time', day: 1, time: '20:00' }),
    recurring('free-five', '5h', { mode: 'free' }, { anchor: now }), once('same-time', '2027-01-03T12:00:00Z'), recurring('early', '1d', { mode: 'time', day: 1, time: '08:00' }), recurring('free-day', '1d', { mode: 'free' })];
  const result = projectToday(tasks, now);
  assert.deepEqual(ids(result.today), ['early', 'late', 'same-time', 'free-week', 'free-five', 'free-day']);
  assert.equal(result.today[3].completed, true);
});

test('weekly fixed execution appears on its chosen cycle-relative day only, daily fixed appears each current day', () => {
  const week = recurring('weekly', '7d', { mode: 'time', day: 3, time: '09:30' });
  assert.deepEqual(projectToday([week], now).today, []);
  assert.deepEqual(ids(projectToday([week], now + 2 * DAY_MS).today), ['weekly']);
  assert.deepEqual(projectToday([week], now + 3 * DAY_MS).today, []);
  const daily = recurring('daily', '1d', { mode: 'time', day: 1, time: '23:59' });
  assert.deepEqual(ids(projectToday([daily], now).today), ['daily']);
});

test('weekly advanced index and day7 use the current cycle, never a static creation date', () => {
  const week = recurring('week', '7d', { mode: 'time', day: 7, time: '00:00' }, { index: 2 });
  assert.deepEqual(ids(projectToday([week], start + 20 * DAY_MS + 1000).today), ['week']);
  assert.deepEqual(projectToday([week], start + 19 * DAY_MS).today, []);
});

test('Beijing day boundary is inclusive at start/exclusive at end and independent of device timezone', () => {
  const prior = process.env.TZ;
  try {
    for (const zone of ['UTC', 'America/New_York', 'Asia/Shanghai']) {
      process.env.TZ = zone;
      const tasks = [once('midnight', '2027-01-02T16:00:00Z'), once('next-midnight', '2027-01-03T16:00:00Z')];
      assert.deepEqual(ids(projectToday(tasks, now).today), ['midnight']);
      assert.deepEqual(ids(projectToday(tasks, Date.parse('2027-01-03T16:00:00Z')).today), ['next-midnight']);
    }
  } finally { if (prior === undefined) delete process.env.TZ; else process.env.TZ = prior; }
});

test('filtering never mutates snapshots or optimistically resets old cycle completion', () => {
  const free = recurring('stale-free', '1d', { mode: 'free' }, { completed: true }), fixed = recurring('stale-fixed', '1d', { mode: 'time', day: 1, time: '20:00' });
  for (const task of [free, fixed]) { Object.freeze(task.cycle); Object.freeze(task.execution); Object.freeze(task); }
  const tasks = Object.freeze([free, fixed]); const result = projectToday(tasks, now + DAY_MS);
  assert.deepEqual(ids(result.today), ['stale-free']); assert.equal(result.today[0].completed, true);
  assert.ok(result.staleCycleIds.has('stale-free')); assert.ok(result.staleCycleIds.has('stale-fixed'));
  assert.equal(tasks[1], fixed); assert.equal(free.cycle.index, 0);
});

function clockFixture(iso) {
  let now = Date.parse(iso), id = 0; const timers = new Map();
  return { now: () => now, set: value => { now = value; }, timers,
    setTimeout(fn, delay) { timers.set(++id, { fn, delay }); return id; }, clearTimeout(id) { timers.delete(id); },
    fire() { const [key, timer] = timers.entries().next().value; timers.delete(key); timer.fn(); } };
}

test('page clock wakes at Beijing midnight, requests one refresh, and minute ticks do not poll Host', () => {
  const clock = clockFixture('2027-01-03T15:59:50Z'), ticks = []; let refreshes = 0;
  const page = createTodayClock({ clock, onTick: value => ticks.push(value), onDayChange: () => refreshes++ });
  assert.equal(clock.timers.size, 1); assert.equal([...clock.timers.values()][0].delay, 10000);
  clock.set(Date.parse('2027-01-03T16:00:00Z')); clock.fire(); assert.equal(refreshes, 1);
  clock.set(clock.now() + 60000); clock.fire(); assert.equal(refreshes, 1); assert.equal(ticks.length, 3);
  page.stop(); assert.equal(clock.timers.size, 0);
});

test('resume/clock rollback update the displayed day without duplicate refresh; disposal prevents stale callbacks', () => {
  const clock = clockFixture('2027-01-03T03:00:00Z'); let ticks = 0, refreshes = 0;
  const page = createTodayClock({ clock, onTick: () => ticks++, onDayChange: () => refreshes++ });
  clock.set(clock.now() + 5 * DAY_MS); page.wake(); assert.equal(refreshes, 0); // caller already reconnects Host
  clock.set(clock.now() - DAY_MS); clock.fire(); assert.equal(refreshes, 1);
  const late = [...clock.timers.values()][0].fn; page.stop(); const before = ticks; late(); assert.equal(ticks, before); assert.equal(clock.timers.size, 0);
});

test('default view is today, All retains full snapshot, and today links are fetched for direct navigation', async () => {
  const calls = [], tasks = [once('future', '2027-01-05T12:00:00Z'), { ...once('today', '2027-01-03T12:00:00Z'), linkedSessionId: 'conversation' }];
  const store = createTaskStore(async endpoint => { calls.push(endpoint); return endpoint === 'list' ? { snapshot: { revision: 1, tasks }, limits: {} } : { items: [] }; }, { now: () => now });
  await store.refresh(); assert.equal(store.getState().view, 'today'); assert.equal(store.getState().snapshot.tasks.length, 2); assert.deepEqual(calls, ['list', 'sessionInfo']);
  assert.equal(store.setView('all'), true); assert.ok(calls.includes('sessionInfo')); assert.equal(store.getState().snapshot.tasks.length, 2);
  assert.equal(store.setView('today'), true); assert.equal(store.setView('invalid'), false); store.dispose();
});

test('reopening defaults to today while unsaved editor/pending state cannot be hidden by view switches', async () => {
  const store = createTaskStore(async () => ({ snapshot: { revision: 1, tasks: [] }, limits: {} })); await store.refresh();
  let leave = store.activate(); store.setView('all'); leave(); leave = store.activate(); assert.equal(store.getState().view, 'today');
  store.openCreate(); store.setEditorField('title', 'Draft'); assert.equal(store.setView('today'), false); leave(); leave = store.activate();
  assert.equal(store.getState().view, 'all'); assert.equal(store.getState().editor.values.title, 'Draft'); store.closeEditor(true);
  assert.equal(store.setView('today'), true); leave(); store.dispose();
});

test('uncertain today completion blocks navigation, preserves operation identity, and retries without duplicate writes', async () => {
  let dropped = false; const requests = [], task = once('task', '2027-01-03T12:00:00Z');
  const store = createTaskStore(async (endpoint, args) => {
    if (endpoint === 'list') return { snapshot: { revision: 1, tasks: [task] }, limits: {} };
    requests.push(structuredClone(args)); if (!dropped) { dropped = true; throw new Error('lost reply'); } return {};
  });
  await store.refresh(); await store.setCompleted('task', true); assert.equal(store.setView('all'), false); assert.equal(store.getState().view, 'today');
  await store.retry(); assert.deepEqual(requests[0], requests[1]); assert.equal(store.setView('all'), true); store.dispose();
});

test('Today is only a view: completion uses the same real RPC/service and persists without filtering Host data', async t => {
  const h = await harness({ clock: { now: () => now, setTimeout: () => 1, clearTimeout() {} } }); t.after(() => h.close());
  await h.service.createTasks({ requestId: 'fixture', tasks: [{ title: 'Today', content: 'Text', dueAt: '2027-01-03T12:00:00Z' }, { title: 'Future', content: 'Text', dueAt: '2027-01-05T12:00:00Z' }, { title: 'Flexible', content: 'Text', repeat: '7d' }] }, ui);
  const rpc = createRpcHandler(h.service, runtime.z, createSchemas(runtime.z));
  const store = createTaskStore(async (endpoint, payload, signal) => { const response = await rpc(endpoint, payload, signal, { principal: { kind: 'owner' } }); if (!response.ok) throw new RpcFailure(response.error.code); return response.value; }); t.after(() => store.dispose());
  await store.refresh(); const today = projectToday(store.getState().snapshot.tasks, now).today; assert.deepEqual(today.map(t => t.title), ['Today', 'Flexible']);
  await store.setCompleted(today[1].id, true); assert.equal(store.getState().view, 'today'); assert.equal(store.getState().snapshot.tasks.length, 3); assert.equal((await h.service.list()).tasks[2].completed, true);
  await h.reopen(); assert.equal((await h.service.list()).tasks[2].completed, true);
});

test('new-day Host refresh replaces stale completion; the projection itself never advances or writes cycles', async t => {
  let time = now; const h = await harness({ clock: { now: () => time, setTimeout: () => 1, clearTimeout() {} } }); t.after(() => h.close());
  const added = await h.service.createTasks({ requestId: 'create', tasks: [{ title: 'Daily', content: 'Text', repeat: '1d', execution: { mode: 'time', day: 1, time: '20:00' } }] }, ui);
  await h.service.setCompleted({ requestId: 'done', taskIds: added.taskIds, completed: true, expectedRevision: 1, expectedCycles: { [added.taskIds[0]]: cycleKey(added.tasks[0]) } }, ui);
  const snapshot = await h.service.list(); time += DAY_MS; const writes = h.faults.writes;
  assert.equal(projectToday(snapshot.tasks, time).today.length, 0); assert.equal(h.faults.writes, writes);
  const fresh = await h.service.list(); assert.equal(projectToday(fresh.tasks, time).today[0].completed, false); assert.equal(h.faults.writes, writes + 1);
});

// Browser timers require their Window receiver; injected Node clocks cannot catch this.
test('default clock preserves the global receiver required by browser timers', () => {
  const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout;
  let scheduled = 0, cancelled = 0;
  try {
    globalThis.setTimeout = function (fn, delay) { assert.equal(this, globalThis); assert.equal(typeof fn, 'function'); assert.ok(delay > 0); scheduled++; return 123; };
    globalThis.clearTimeout = function () { assert.equal(this, globalThis); cancelled++; };
    const clock = createTodayClock({ onTick() {}, onDayChange() {} });
    clock.wake(); clock.stop();
    assert.equal(scheduled, 2); assert.equal(cancelled, 3);
  } finally { globalThis.setTimeout = originalSet; globalThis.clearTimeout = originalClear; }
});
