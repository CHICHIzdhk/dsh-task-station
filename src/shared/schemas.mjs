import { validExecution, upgradeExecutionTask } from './execution.mjs';
import { validCycle } from './recurrence.mjs';
/** Shared strict schemas. Version 1 decoders exist only for persisted migration and old receipts. */
export function createSchemas(z, config = {}) {
  const limits = z.object({
    titleMaxChars: z.number().int().positive().default(500),
    maxBatchSize: z.number().int().positive().default(50),
    maxTasks: z.number().int().positive().default(5000),
  }).strict().parse(config);
  const id = z.string().min(1).max(4096);
  const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
  const timestamp = z.string().datetime();
  const title = z.string().min(1).refine(value => value === value.trim());
  const baseTask = z.object({
    id, title, completed: z.boolean(), createdAt: timestamp, updatedAt: timestamp,
    completedAt: timestamp.nullable(), createdBy: z.enum(['user', 'assistant']), updatedBy: z.enum(['user', 'assistant']),
    sourceSessionId: id.optional(),
  }).strict();
  const matchesCompletion = value => value.completed === (value.completedAt !== null);
  const legacyTask = baseTask.refine(matchesCompletion);
  // Stored values are independent of today's input limits; never hide historical tasks by lowering a limit.
  const previousTask = baseTask.extend({ content: z.string(), dueAt: timestamp.nullable() }).strict().refine(matchesCompletion);
  const v4Task = baseTask.extend({ content: z.string(), dueAt: timestamp.nullable(), linkedSessionId: id.nullable() }).strict().refine(matchesCompletion);
  const repeat = z.enum(['once', '5h', '1d', '7d']);
  const cycle = z.object({ id, anchorAt: timestamp, index: revision, dueOffsetMs: z.number().int().nonnegative().nullable() }).strict().nullable();
  const v5Task = baseTask.extend({ content: z.string(), dueAt: timestamp.nullable(), linkedSessionId: id.nullable(), repeat, cycle,
    updatedBy: z.enum(['user', 'assistant', 'system']) }).strict().refine(matchesCompletion).refine(validCycle, { message: 'Invalid recurrence state' });
  const execution = z.discriminatedUnion('mode', [z.object({ mode: z.literal('free') }).strict(),
    z.object({ mode: z.literal('time'), day: z.number().int().min(1).max(7), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }).strict()]).nullable();
  const task = baseTask.extend({ content: z.string(), dueAt: timestamp.nullable(), linkedSessionId: id.nullable(), repeat, cycle, execution,
    updatedBy: z.enum(['user', 'assistant', 'system']) }).strict().refine(matchesCompletion).refine(validCycle)
    .refine(value => validExecution(value.repeat, value.execution), { message: 'Invalid execution setting' });
  const expectedCycles = z.record(id, z.string().min(1).max(8192).nullable());
  const inputTitle = z.string().transform(value => value.trim()).pipe(z.string().min(1).max(limits.titleMaxChars));
  const dueAt = z.string().datetime({ offset: true }).transform(value => new Date(value).toISOString()).nullable();
  const detail = z.object({ title: inputTitle, content: z.string().trim().min(1).max(5000), dueAt: dueAt.default(null), repeat: repeat.default('once'), execution: execution.optional() }).strict();
  const storedDetail = z.object({ title, content: z.string(), dueAt: timestamp.nullable() }).strict();
  const storedDetailV5 = storedDetail.extend({ repeat: repeat.optional() }).strict();
  const patch = z.object({ execution: execution.optional(), repeat: repeat.optional(), title: inputTitle.optional(), content: z.string().trim().min(1).max(5000).optional(),
    dueAt: z.string().datetime({ offset: true }).transform(value => new Date(value).toISOString()).nullable().optional(),
  }).strict().transform(value => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)))
    .refine(value => Object.keys(value).length > 0, { message: 'At least one editable field is required' });
  const storedPatch = z.object({ title: title.optional(), content: z.string().optional(), dueAt: timestamp.nullable().optional() }).strict()
    .refine(value => Object.keys(value).length > 0);
  const storedPatchV5 = storedPatch.safeExtend({ repeat: repeat.optional() });
  const storedDetailV6 = storedDetailV5.extend({ execution: execution.optional() });
  const storedPatchV6 = storedPatchV5.safeExtend({ execution: execution.optional() });
  const oldOperations = [
    z.object({ operation: z.literal('add'), titles: z.array(title).min(1) }).strict(),
    z.object({ operation: z.literal('set-completed'), taskIds: z.array(id).min(1), completed: z.boolean(), expectedRevision: revision }).strict(),
  ];
  const v2Operations = [...oldOperations, z.object({ operation: z.literal('update'), taskId: id, patch: storedPatch, expectedRevision: revision }).strict()];
  const v3Operations = [...v2Operations, z.object({ operation: z.literal('create'), tasks: z.array(storedDetail).min(1) }).strict()];
  const v4Operations = [...v3Operations, z.object({ operation: z.literal('link'), taskId: id, linkedSessionId: id.nullable(), expectedRevision: revision }).strict()];
  const v5Operations = [oldOperations[0], oldOperations[1].extend({ expectedCycles: expectedCycles.optional() }).strict(),
    z.object({ operation: z.literal('update'), taskId: id, patch: storedPatchV5, expectedRevision: revision }).strict(),
    z.object({ operation: z.literal('create'), tasks: z.array(storedDetailV5).min(1) }).strict(), v4Operations[4]];
  const v6Operations = [v5Operations[0], v5Operations[1],
    z.object({ operation: z.literal('update'), taskId: id, patch: storedPatchV6, expectedRevision: revision }).strict(),
    z.object({ operation: z.literal('create'), tasks: z.array(storedDetailV6).min(1) }).strict(), v5Operations[4]];
  const operations = [...v6Operations, z.object({ operation: z.literal('delete'), taskId: id, expectedRevision: revision }).strict()];
  function boardFor(item, version) {
    const legacy = version === 1;
    const ops = legacy ? oldOperations : version === 2 ? v2Operations : version === 3 ? v3Operations : version === 4 ? v4Operations : version === 5 ? v5Operations : version === 6 ? v6Operations : operations;
    const receipt = z.object({
      requestId: id, actorScope: z.enum(['ui', 'tool']), operation: z.enum(ops.map(op => op.shape.operation.value)),
      normalizedPayload: z.discriminatedUnion('operation', ops),
      committedRevision: revision, taskIds: z.array(id), tasks: z.array(item),
    }).strict().refine(value => value.operation === value.normalizedPayload.operation);
    return z.object({ ...legacy ? {} : { formatVersion: z.literal(version) }, revision, tasks: z.array(item), receipts: z.array(receipt) }).strict()
      .superRefine((value, ctx) => {
        if (version >= 6 && value.tasks.some(task => task.repeat !== 'once' && (task.dueAt !== null || task.cycle.dueOffsetMs !== null))) ctx.addIssue({ code: 'custom', message: 'Recurring current tasks use execution, not deadlines' });
        for (const [values, label] of [[value.tasks.map(t => t.id), 'task IDs'], [value.receipts.map(r => r.requestId), 'request IDs']]) {
          if (new Set(values).size !== values.length) ctx.addIssue({ code: 'custom', message: `Duplicate ${label}` });
        }
        for (const r of value.receipts) {
          if (r.committedRevision < 1 || r.committedRevision > value.revision) ctx.addIssue({ code: 'custom', message: 'Invalid receipt revision' });
          if (JSON.stringify(r.taskIds) !== JSON.stringify(r.tasks.map(t => t.id))) ctx.addIssue({ code: 'custom', message: 'Receipt targets differ from saved result' });
        }
      });
  }
  const legacyBoard = boardFor(legacyTask, 1), v2Board = boardFor(previousTask, 2), v3Board = boardFor(previousTask, 3), v4Board = boardFor(v4Task, 4), v5Board = boardFor(v5Task, 5), v6Board = boardFor(task, 6), currentBoard = boardFor(task, 7);
  return {
    limits, board: z.union([currentBoard, v6Board, v5Board, v4Board, v3Board, v2Board, legacyBoard]), currentBoard, v6Board, v5Board, v4Board, v3Board, v2Board, legacyBoard, task, execution,
    snapshot: z.object({ revision, tasks: z.array(task) }).strict(),
    actor: z.object({ actorScope: z.enum(['ui', 'tool']), sourceSessionId: id.optional() }).strict()
      .refine(value => value.actorScope !== 'ui' || value.sourceSessionId === undefined, { message: 'UI actors cannot supply a source session' }),
    add: z.object({ requestId: id, titles: z.array(inputTitle).min(1).max(limits.maxBatchSize) }).strict(),
    create: z.object({ requestId: id, tasks: z.array(detail).min(1).max(limits.maxBatchSize) }).strict(),
    setCompleted: z.object({ expectedCycles: expectedCycles.refine(value => Object.keys(value).length <= limits.maxBatchSize).optional(), requestId: id, taskIds: z.array(id).min(1).max(limits.maxBatchSize), completed: z.boolean(), expectedRevision: revision }).strict(),
    link: z.object({ requestId: id, taskId: id, linkedSessionId: id.nullable(), expectedRevision: revision }).strict(),
    delete: z.object({ requestId: id, taskId: id, expectedRevision: revision, confirmed: z.literal(true) }).strict(),
    update: z.object({ requestId: id, taskId: id, patch, expectedRevision: revision }).strict(),
  };
}

export function upgradeBoard(board, schemas) {
  if (board.formatVersion === 6) return schemas.currentBoard.parse({ ...board, formatVersion: 7 });
  return schemas.currentBoard.parse({ ...board, formatVersion: 7, tasks: board.tasks.map(task => upgradeExecutionTask(task)),
    receipts: board.receipts.map(receipt => ({ ...receipt, tasks: receipt.tasks.map(task => upgradeExecutionTask(task, true)) })) });
}
