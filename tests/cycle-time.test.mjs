import test from 'node:test';
import assert from 'node:assert/strict';
import { beijingTimeInput, deadlineFromCycleTime, localDateInput } from '../src/client/dates.mjs';
import { createTaskStore } from '../src/client/store.mjs';
import { createRpcHandler } from '../src/host/rpc.mjs';
import { RpcFailure } from '../src/shared/rpc.mjs';
import { createSchemas } from '../src/shared/schemas.mjs';
import { harness } from './harness.mjs';
import runtime from './runtime.cjs';
const now = Date.parse('2027-01-03T03:00:00Z'); // Beijing Jan 3 11:00
const cycle = { id: 'rule', anchorAt: '2027-01-02T16:00:00.000Z', index: 0, dueOffsetMs: null };

test('time-only recurring deadlines use Beijing time in different device timezones', () => {
  const prior = process.env.TZ;
  try {
    for (const zone of ['Asia/Shanghai', 'America/New_York', 'UTC']) {
      process.env.TZ = zone;
      assert.equal(beijingTimeInput('2027-01-03T12:00:19.234Z'), '20:00');
      assert.equal(deadlineFromCycleTime('20:00', '1d', { now }), '2027-01-03T12:00:00.000Z');
    }
  } finally { if (prior === undefined) delete process.env.TZ; else process.env.TZ = prior; }
});

test('seven-day time maps to cycle start day, also after many advanced cycles', () => {
  assert.equal(deadlineFromCycleTime('20:00', '7d', { now }), '2027-01-03T12:00:00.000Z');
  assert.equal(deadlineFromCycleTime('20:00', '7d', { now, cycle: { ...cycle, index: 2 } }), '2027-01-17T12:00:00.000Z');
});

test('daily midnight is included, empty clears and invalid hour/minute formats are rejected', () => {
  assert.equal(deadlineFromCycleTime('00:00', '1d', { now }), cycle.anchorAt);
  assert.equal(deadlineFromCycleTime('', '7d', { now }), null);
  for (const value of ['24:00', '12:60', '8:00', '2027-01-03T20:00', 'invalid']) assert.throws(() => deadlineFromCycleTime(value, '1d', { now }));
});

test('five-hour input accepts only the unique occurrence inside its window, including overnight', () => {
  assert.equal(deadlineFromCycleTime('12:00', '5h', { now }), '2027-01-03T04:00:00.000Z');
  assert.throws(() => deadlineFromCycleTime('16:00', '5h', { now }), /cycle-time-outside/); // exclusive end
  assert.throws(() => deadlineFromCycleTime('10:00', '5h', { now }), /cycle-time-outside/);
  const late = Date.parse('2027-01-03T15:00:00Z'); // 23:00 Beijing
  assert.equal(deadlineFromCycleTime('02:00', '5h', { now: late }), '2027-01-03T18:00:00.000Z');
});

function fixture(task) {
  const calls = []; const store = createTaskStore(async (endpoint, payload) => {
    calls.push({ endpoint, payload: structuredClone(payload) });
    if (endpoint === 'list') return { snapshot: { revision: 1, tasks: task ? [task] : [] }, limits: {} };
    return {};
  }, { now: () => now }); return { store, calls };
}

test('new recurring form sends execution and selecting free clears only the schedule', async () => {
  const { store, calls } = fixture(); await store.refresh(); store.openCreate(); store.setEditorField('title', 'English'); store.setEditorField('content', '50 words');
  store.setEditorField('repeat', '7d'); store.setEditorField('executionTime', '20:00'); store.setEditorField('executionDay', '4'); await store.saveEditor();
  const created = calls.find(c => c.endpoint === 'create').payload.tasks[0]; assert.equal(created.dueAt, null); assert.deepEqual(created.execution, { mode: 'time', day: 4, time: '20:00' }); store.dispose();
  const task = { id: 'task', title: 'Weekly', content: 'Practice', repeat: '7d', cycle, dueAt: null, execution: { mode: 'time', day: 4, time: '20:00' } };
  const clear = fixture(task); await clear.store.refresh(); clear.store.openEdit(task.id); clear.store.setEditorField('executionTime', 'free'); await clear.store.saveEditor();
  assert.deepEqual(clear.calls.find(c => c.endpoint === 'update').payload.patch, { execution: { mode: 'free' } }); clear.store.dispose();
});

test('untouched execution is preserved; changing its clock keeps the chosen weekly day', async () => {
  const task = { id: 'task', title: 'Weekly', content: 'Practice', repeat: '7d', cycle, dueAt: null, execution: { mode: 'time', day: 4, time: '20:00' } };
  const { store, calls } = fixture(task); await store.refresh(); store.openEdit(task.id); assert.equal(store.getState().editor.values.executionTime, '20:00');
  store.setEditorField('title', 'Renamed'); await store.saveEditor(); assert.deepEqual(calls.find(c => c.endpoint === 'update').payload.patch, { title: 'Renamed' });
  store.openEdit(task.id); store.setEditorField('executionTime', '21:00'); await store.saveEditor();
  assert.deepEqual(calls.filter(c => c.endpoint === 'update')[1].payload.patch.execution, { mode: 'time', day: 4, time: '21:00' }); store.dispose();
});

test('single deadline and recurring execution remain separate drafts when switching type', async () => {
  const dueAt = '2027-01-03T12:00:00.000Z'; const task = { id: 'task', title: 'Task', content: 'Text', repeat: 'once', dueAt, cycle: null, execution: null };
  const { store } = fixture(task); await store.refresh(); store.openEdit(task.id); store.setEditorField('repeat', '1d');
  assert.equal(store.getState().editor.values.executionTime, 'free'); store.setEditorField('executionTime', '21:00'); store.setEditorField('repeat', 'once');
  assert.equal(store.getState().editor.values.dueLocal, localDateInput(dueAt)); store.dispose();
});

test('five-hour editor locks execution to free even when a caller tries to set a clock', async () => {
  const { store, calls } = fixture(); await store.refresh(); store.openCreate(); store.setEditorField('title', 'A'); store.setEditorField('content', 'B'); store.setEditorField('repeat', '5h'); store.setEditorField('executionTime', '10:00');
  assert.equal(store.getState().editor.values.executionTime, 'free'); await store.saveEditor(); assert.deepEqual(calls.find(c => c.endpoint === 'create').payload.tasks[0].execution, { mode: 'free' }); store.dispose();
});

test('real RPC/store create and edit weekly execution without restarting its cycle', async t => {
  const h = await harness({ clock: { now: () => now, setTimeout: () => undefined, clearTimeout() {} } }); t.after(() => h.close());
  const rpc = createRpcHandler(h.service, runtime.z, createSchemas(runtime.z));
  const store = createTaskStore(async (endpoint, payload, signal) => { const response = await rpc(endpoint, payload, signal, { principal: { kind: 'owner' } }); if (!response.ok) throw new RpcFailure(response.error.code); return response.value; }, { now: () => now }); t.after(() => store.dispose());
  await store.refresh(); store.openCreate(); store.setEditorField('title', 'Weekly'); store.setEditorField('content', 'Practice'); store.setEditorField('repeat', '7d'); store.setEditorField('executionTime', '20:00'); store.setEditorField('executionDay', '6'); await store.saveEditor();
  const first = store.getState().snapshot.tasks[0]; assert.equal(first.dueAt, null); assert.deepEqual(first.execution, { mode: 'time', day: 6, time: '20:00' });
  store.openEdit(first.id); store.setEditorField('executionTime', '21:30'); await store.saveEditor(); const edited = (await h.service.list()).tasks[0];
  assert.deepEqual(edited.execution, { mode: 'time', day: 6, time: '21:30' }); assert.equal(edited.cycle.id, first.cycle.id); assert.equal(edited.cycle.index, first.cycle.index);
});
