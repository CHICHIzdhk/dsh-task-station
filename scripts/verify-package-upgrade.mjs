// Verify two extracted release services against one disposable real JSON backend.
// Usage: node scripts/verify-package-upgrade.mjs <old service.mjs> <new service.mjs>
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { harness, stored, ui, tool } from '../tests/harness.mjs';
import { cycleKey } from '../src/shared/recurrence.mjs';

const [oldFile, newFile] = process.argv.slice(2);
assert.ok(oldFile && newFile, 'Supply two extracted release service files');
const oldRelease = await import(pathToFileURL(path.resolve(oldFile)));
const newRelease = await import(pathToFileURL(path.resolve(newFile)));
assert.equal(oldRelease.DOMAIN_NAME, newRelease.DOMAIN_NAME);
const clock = { now: () => Date.parse('2027-01-01T08:00:00Z'), setTimeout: () => 1, clearTimeout() {} };
const h = await harness({ clock, sessionCatalog: { async requireActive() {} } });
let service;
try {
  await h.service.close();
  service = await oldRelease.openTaskStation(h.options);
  const input = { requestId: 'tool:["upgrade-session","upgrade-call","user_tasks_add"]', tasks: [
    { title: '单次 task', content: 'Preserve content', dueAt: '2027-01-02T12:00:00Z', repeat: 'once' },
    { title: 'Recurring task', content: 'Preserve cycle', dueAt: null, repeat: '7d', execution: { mode: 'time', day: 3, time: '20:00' } },
  ] };
  const receipt = await service.createTasks(input, tool);
  await service.linkSession({ requestId: 'upgrade-link', taskId: receipt.tasks[0].id, linkedSessionId: 'linked-conversation', expectedRevision: 1 }, ui);
  await service.setCompleted({ requestId: 'upgrade-complete', taskIds: [receipt.tasks[1].id], completed: true,
    expectedRevision: 2, expectedCycles: { [receipt.tasks[1].id]: cycleKey(receipt.tasks[1]) } }, tool);
  const before = await stored(h), bytes = await fs.readFile(h.file);
  await service.close();
  service = await newRelease.openTaskStation(h.options);
  assert.deepEqual(await stored(h), before, 'Entire board, including receipts, must survive opening');
  assert.deepEqual(await fs.readFile(h.file), bytes, 'Opening must not rewrite the store');
  assert.deepEqual((await service.list()).tasks, before.tasks);
  const replay = await service.createTasks(input, tool);
  assert.deepEqual(replay, { ...receipt, replayed: true });
  assert.deepEqual(await stored(h), before, 'Historical request replay must not duplicate tasks');
  await assert.rejects(() => service.createTasks({ ...input, tasks: [{ ...input.tasks[0], content: 'Changed' }, input.tasks[1]] }, tool),
    error => error.code === 'task-station/request-id-reused');
  const result = await service.updateTask({ requestId: 'upgrade-edit', taskId: before.tasks[0].id,
    expectedRevision: before.revision, patch: { content: 'Edited after rename' } }, ui);
  const after = await stored(h);
  assert.equal(result.tasks[0].content, 'Edited after rename');
  assert.equal(after.tasks.length, 2);
  assert.deepEqual(after.tasks[1], before.tasks[1]);
  assert.equal(after.tasks[0].linkedSessionId, 'linked-conversation');
  assert.equal(after.tasks[0].sourceSessionId, tool.sourceSessionId);
  assert.deepEqual(after.receipts.slice(0, before.receipts.length), before.receipts);
  await service.close();
  service = await oldRelease.openTaskStation(h.options);
  assert.deepEqual(await stored(h), after, 'The previous v7 release must read the renamed release data');
  console.log(JSON.stringify({ passed: true, tasks: 2, preserved: ['IDs', 'content', 'completion', 'cycle', 'execution', 'source', 'link', 'receipts'],
    receiptReplay: true, changedReplayRejected: true, mutationAfterUpgrade: true, previousV7CanReopen: true }));
} finally {
  await service?.close();
  await h.close();
}
