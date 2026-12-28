import test from 'node:test';
import assert from 'node:assert/strict';
import { contentPreview, quickDeadline, executionPreview, editClockPart } from '../src/client/presentation.mjs';
import { deadlineFromLocal } from '../src/client/dates.mjs';
import { beijingMidnight } from '../src/shared/recurrence.mjs';
import { executionAt } from '../src/shared/execution.mjs';

test('content expansion preserves complete text and never splits emoji at the preview boundary', () => {
  for (const text of ['', '短内容', '第一行\n第二行\n第三行']) assert.deepEqual(contentPreview(text), { text, expandable: false });
  const text = 'a'.repeat(159) + '😀' + '结尾'; const result = contentPreview(text);
  assert.equal(result.expandable, true); assert.ok(result.text.endsWith('😀…')); assert.equal(text.endsWith('结尾'), true);
  assert.equal(contentPreview('1\n2\n3\n4').text, '1\n2\n3…');
});
test('today/tomorrow shortcuts preserve selected HH:mm, use local calendar dates, and handle month/year changes', () => {
  const prior = process.env.TZ; process.env.TZ = 'Asia/Shanghai';
  try {
    const now = Date.parse('2026-12-31T15:59:20Z');
    assert.equal(quickDeadline('', 0, now), '2026-12-31T23:59');
    assert.equal(quickDeadline('2026-10-01T20:30', 1, now), '2027-01-01T20:30');
    assert.equal(deadlineFromLocal(quickDeadline('2026-10-01T20:30', 1, now)), '2027-01-01T12:30:00.000Z');
    assert.throws(() => quickDeadline('', 2, now));
  } finally { if (prior === undefined) delete process.env.TZ; else process.env.TZ = prior; }
});
test('tomorrow means a local calendar day even across DST; one-time parsing still rejects nonexistent local times', () => {
  const prior = process.env.TZ; process.env.TZ = 'America/New_York';
  try {
    const now = Date.parse('2027-03-13T17:00:00Z');
    const value = quickDeadline('2027-02-01T20:30', 1, now); assert.equal(value, '2027-03-14T20:30');
    assert.equal(deadlineFromLocal(value), '2027-03-15T00:30:00.000Z');
    assert.throws(() => deadlineFromLocal(quickDeadline('2027-02-01T02:30', 1, now)));
  } finally { if (prior === undefined) delete process.env.TZ; else process.env.TZ = prior; }
});
test('editor day preview agrees with the actual service execution rule for all seven cycle-relative days', () => {
  const start = beijingMidnight(Date.parse('2027-01-03T03:00:00Z'));
  for (let day = 1; day <= 7; day++) {
    const task = { repeat: '7d', cycle: { id: 'cycle', anchorAt: new Date(start).toISOString(), index: 0, dueOffsetMs: null }, execution: { mode: 'time', day, time: '20:30' } };
    assert.equal(executionPreview(start, day, '20:30'), executionAt(task));
  }
  for (const [day, time] of [[0, '20:30'], [8, '20:30'], [1, '24:00'], [1, 'free'], [1, '20:']]) assert.equal(executionPreview(start, day, time), null);
});

test('typing hour/minute digits does not prepend zero mid-edit and blur produces the valid minute-precision request', () => {
  let value = editClockPart('12:00', 'hour', ''); assert.equal(value, ':00');
  value = editClockPart(value, 'hour', '2'); assert.equal(value, '2:00');
  value = editClockPart(value, 'hour', '20'); assert.equal(value, '20:00');
  value = editClockPart(value, 'minute', '3'); assert.equal(value, '20:3');
  value = editClockPart(value, 'minute', '30'); assert.equal(value, '20:30');
  assert.equal(editClockPart(value, 'minute', '3', true), '20:03');
  assert.equal(editClockPart(value, 'hour', '2', true), '02:30');
  assert.equal(editClockPart(value, 'minute', '', true), '20:');
  assert.equal(editClockPart(value, 'minute', '60', true), '20:60');
});
