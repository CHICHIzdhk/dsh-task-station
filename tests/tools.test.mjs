import test from 'node:test';
import assert from 'node:assert/strict';
import { harness, stored, deferred } from './harness.mjs';
import runtime from './runtime.cjs';
import { createTaskTools } from '../src/host/tools.mjs';
import { createSchemas } from '../src/shared/schemas.mjs';
import { createRpcHandler } from '../src/host/rpc.mjs';
import { codes } from '../src/shared/errors.mjs';

const addArgs = titles => ({ tasks: titles.map(title => ({ title, content: 'Test task details' })) });

async function setup(t, config) {
  const h = await harness({ config }); t.after(() => h.close());
  const schemas = createSchemas(runtime.z, config);
  const tools = createTaskTools(h.service, { defineTool: runtime.defineTool, z: runtime.z, schemas });
  await h.ctx.plugin(runtime.SessionData);
  await h.ctx.plugin(runtime.SessionProjection);
  await h.ctx.plugin(runtime.SystemPrompt);
  await h.ctx.plugin(runtime.Tools);
  for (const tool of tools) h.ctx.tools.register(tool);
  const pipeline = new runtime.ToolExecutionPipeline(h.ctx, { get: name => tools.find(tool => tool.name === name) });
  const exec = (callId = 'call', sessionId = 'session') => ({ callId, rootCallId: 'root', agent: { id: 'agent', session: { id: sessionId } }, signal: new AbortController().signal });
  const direct = (name, args, context = exec()) => tools.find(tool => tool.name === name).execute(args, context);
  async function invoke(name, args, context = exec()) {
    const prepared = await pipeline.prepare({ ...context, name, arguments: args });
    const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared;
    return pipeline.complete(prepared.exec, outcome);
  }
  return { h, tools, exec, direct, invoke, rpc: createRpcHandler(h.service, runtime.z, schemas) };
}

test('DSH pipeline validates and renders task tools; AI and UI share one durable service', async t => {
  const { h, invoke, exec, rpc } = await setup(t);
  const add = await invoke('user_tasks_add', addArgs(['  Read chapter  ', 'Do exercises']));
  assert.equal(add.isError, false, JSON.stringify(add));
  assert.equal(add.value.tasks.length, 2);
  assert.equal(add.value.tasks[0].createdBy, 'assistant');
  assert.equal(add.value.tasks[0].sourceSessionId, 'session');
  assert.deepEqual(JSON.parse(add.content[0].text), add.value);
  const owner = { principal: { kind: 'owner' } };
  const uiList = await rpc('list', {}, new AbortController().signal, owner);
  assert.equal(uiList.value.snapshot.tasks.length, 2);
  const done = await invoke('user_tasks_set_completed', { taskIds: add.value.taskIds, completed: true, expectedRevision: 1 }, exec('complete'));
  assert.equal(done.isError, false, JSON.stringify(done));
  assert.ok(done.value.tasks.every(task => task.completed));
  const reopened = await rpc('complete', { operationId: '11111111-1111-4111-8111-111111111111', taskIds: [add.value.taskIds[0]], completed: false, expectedRevision: 2 }, new AbortController().signal, owner);
  assert.equal(reopened.ok, true);
  const list = await invoke('user_tasks_list', {}, exec('list'));
  assert.equal(list.isError, false, JSON.stringify(list));
  assert.equal(list.value.revision, 3);
  assert.equal(list.value.tasks[0].completed, false);
  assert.equal(list.value.tasks[0].updatedBy, 'user');
  assert.equal('receipts' in list.value, false);
  await h.reopen(); assert.equal((await h.service.list()).revision, 3);
});

test('trusted leaf call identity deduplicates retries, detects changed content and separates sessions', async t => {
  const { h, direct, exec } = await setup(t);
  const first = await direct('user_tasks_add', addArgs(['a']));
  const replay = await direct('user_tasks_add', addArgs(['a']));
  assert.equal(replay.replayed, true); assert.deepEqual(replay.taskIds, first.taskIds);
  await assert.rejects(direct('user_tasks_add', addArgs(['b'])), { code: codes.reused });
  await direct('user_tasks_add', addArgs(['b']), exec('second-leaf'));
  await direct('user_tasks_add', addArgs(['c']), exec('call', 'other-session'));
  assert.equal((await stored(h)).tasks.length, 3);
});

test('model cannot forge identities; missing context and invalid batch inputs never write', async t => {
  const { h, direct, invoke, exec } = await setup(t, { maxBatchSize: 2, titleMaxChars: 8 });
  for (const field of ['requestId', 'actor', 'sourceSessionId']) {
    await assert.rejects(direct('user_tasks_add', { ...addArgs(['a']), [field]: 'forged' }), { code: codes.invalidInput });
  }
  for (const context of [{}, { callId: 'x' }, { ...exec(), agent: {} }, { ...exec(), callId: undefined }]) {
    await assert.rejects(direct('user_tasks_list', {}, context), { code: codes.invalidInput });
  }
  for (const titles of [[], ['a', 'b', 'c'], ['         '], ['too long title']]) {
    await assert.rejects(direct('user_tasks_add', addArgs(titles)), { code: codes.invalidInput });
  }
  const invalid = await invoke('user_tasks_add', addArgs([123]));
  assert.equal(invalid.isError, true);
  assert.equal((await stored(h)).revision, 0);
});

test('completion conflicts and missing targets are atomic; receipt replay precedes revision checks', async t => {
  const { h, direct, exec } = await setup(t);
  const a = await direct('user_tasks_add', addArgs(['a', 'b']));
  const input = { taskIds: a.taskIds, completed: true, expectedRevision: 1 };
  await direct('user_tasks_set_completed', input, exec('done'));
  assert.equal((await direct('user_tasks_set_completed', input, exec('done'))).replayed, true);
  await assert.rejects(direct('user_tasks_set_completed', input, exec('stale')), { code: codes.conflict });
  await assert.rejects(direct('user_tasks_set_completed', { ...input, expectedRevision: 2, taskIds: [a.taskIds[0], 'missing'] }, exec('missing')), { code: codes.notFound });
  assert.equal((await stored(h)).revision, 2);
});

test('cancelled and failed tools never render success; an accepted write settles only after persistence', async t => {
  const { h, direct, invoke, exec } = await setup(t);
  const aborted = exec(); aborted.signal = AbortSignal.abort();
  const cancelled = await invoke('user_tasks_add', addArgs(['cancelled']), aborted);
  assert.equal(cancelled.isError, true); assert.equal((await stored(h)).revision, 0);
  h.faults.next = 'reject';
  const failed = await invoke('user_tasks_add', addArgs(['failed']));
  assert.equal(failed.isError, true); assert.match(failed.content[0].text, /task-station\/store-unavailable/);
  const entered = deferred(), release = deferred(); let settled = false;
  h.faults.beforeWrite = async () => { entered.resolve(); await release.promise; };
  const pending = direct('user_tasks_add', addArgs(['durable']), exec('write')).then(result => { settled = true; return result; });
  await entered.promise; assert.equal(settled, false); release.resolve(); await pending;
  assert.equal((await stored(h)).tasks[0].title, 'durable');
});

test('normal DSH policy can deny task tools before execution', async t => {
  const { h, invoke } = await setup(t);
  h.ctx.on('tools/pre-execute', async () => ({ kind: 'deny', reason: 'test policy refusal' }));
  const result = await invoke('user_tasks_add', addArgs(['denied']));
  assert.equal(result.isError, true); assert.match(result.content[0].text, /test policy refusal/);
  assert.equal((await stored(h)).revision, 0);
});

test('concurrent UI and tool appends retain both tasks on the shared service', async t => {
  const { h, direct, rpc } = await setup(t);
  const [ai, ui] = await Promise.all([
    direct('user_tasks_add', addArgs(['AI append'])),
    rpc('add', { operationId: '22222222-2222-4222-8222-222222222222', titles: ['UI append'] }, new AbortController().signal, { principal: { kind: 'owner' } }),
  ]);
  assert.equal(ai.replayed, false); assert.equal(ui.ok, true);
  const board = await stored(h);
  assert.deepEqual(board.tasks.map(task => task.title).sort(), ['AI append', 'UI append']);
  assert.equal(board.revision, 2);
});

test('unknown commit is reported as an error; reopen plus the same trusted call replays once', async t => {
  const { h, direct } = await setup(t);
  h.faults.next = 'unknown-after';
  await assert.rejects(direct('user_tasks_add', addArgs(['uncertain'])), { code: codes.unknown });
  await assert.rejects(direct('user_tasks_list', {}), { code: codes.unknown });
  await h.reopen();
  const tools = createTaskTools(h.service, { defineTool: runtime.defineTool, z: runtime.z, schemas: createSchemas(runtime.z) });
  const replay = await tools.find(tool => tool.name === 'user_tasks_add').execute(addArgs(['uncertain']), {
    callId: 'call', agent: { session: { id: 'session' } }, signal: new AbortController().signal,
  });
  assert.equal(replay.replayed, true); assert.equal((await stored(h)).tasks.length, 1);
});
