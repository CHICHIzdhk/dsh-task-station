import test from 'node:test';
import assert from 'node:assert/strict';
import { createTaskStore } from '../src/client/store.mjs';
import { codes } from '../src/shared/errors.mjs';
const now = Date.parse('2027-01-03T03:00:00Z');
const once = (id, dueAt) => ({ id, title: id, content: 'Text', repeat: 'once', cycle: null, execution: null, completed: false, dueAt, linkedSessionId: id + '-session' });
const today = once('today', '2027-01-03T12:00:00Z'), future = once('future', '2027-01-05T12:00:00Z'), overdue = once('overdue', '2027-01-01T12:00:00Z');
const snapshot = { revision: 1, tasks: [today, future, overdue] };
test('Today reads metadata only for today/overdue rows; All reads all links and switching back narrows them', async () => {
 const calls = [], store = createTaskStore(async (endpoint, args) => {
  if (endpoint === 'list') return { snapshot, limits: {} };
  calls.push(args.sessionIds); return { items: args.sessionIds.map(sessionId => ({ sessionId, title: 'Linked ' + sessionId, status: 'active' })) };
 }, { now: () => now });
 await store.refresh(); assert.deepEqual(calls.at(-1), ['today-session', 'overdue-session']);
 assert.equal(store.getState().linkedSessions['today-session'].title, 'Linked today-session');
 store.setView('all'); assert.deepEqual(calls.at(-1), ['today-session', 'future-session', 'overdue-session']);
 store.setView('today'); assert.deepEqual(calls.at(-1), ['today-session', 'overdue-session']);
 assert.equal(store.getState().snapshot.tasks.length, 3); store.dispose();
});
test('Today navigation checks current conversation availability and never mutates a task', async () => {
 const opened = [], calls = [];
 const store = createTaskStore(async (endpoint, args) => { calls.push(endpoint); if (endpoint === 'list') return { snapshot, limits: {} };
  return { items: args.sessionIds.map(sessionId => ({ sessionId, title: 'Conversation', status: 'active' })) };
 }, { now: () => now, navigateSession: async id => opened.push(id) });
 await store.refresh(); await store.openLinked('today'); assert.equal(store.getState().view, 'today'); assert.deepEqual(opened, ['today-session']);
 assert.deepEqual(calls.filter(name => !['list', 'sessionInfo'].includes(name)), []); store.dispose();
});
test('missing or archived links from Today show business errors and never navigate', async () => {
 for (const [status, code] of [['missing', codes.sessionMissing], ['archived', codes.sessionArchived]]) {
  let opened = false;
  const store = createTaskStore(async (endpoint, args) => endpoint === 'list' ? { snapshot, limits: {} }
   : { items: args.sessionIds.map(sessionId => ({ sessionId, title: 'Unavailable', status })) }, { now: () => now, navigateSession: async () => { opened = true; } });
  await store.refresh(); await store.openLinked('today'); assert.equal(opened, false); assert.equal(store.getState().error, code); assert.equal(store.getState().view, 'today'); store.dispose();
 }
});
test('visible-only metadata refresh now works on Today while the panel is active and stops after leaving', async () => {
 let reads = 0; const store = createTaskStore(async (endpoint, args) => {
  if (endpoint === 'list') return { snapshot, limits: {} }; reads++; return { items: args.sessionIds.map(sessionId => ({ sessionId, title: 'Updated', status: 'active' })) };
 }, { now: () => now });
 await store.refresh(); const leave = store.activate(); await store.refreshLinks(); const before = reads;
 await store.refreshLinks({ visibleOnly: true }); assert.equal(reads, before + 1);
 leave(); const after = reads; await store.refreshLinks({ visibleOnly: true }); assert.equal(reads, after); store.dispose();
});
