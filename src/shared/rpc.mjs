export const RPC_CHANNEL = '/user-task-station';
export const OBSERVE_PATH = '/api/user-task-station/observe';

/** Strict wire schemas shared by Host and browser. Actor/sourceSessionId are never wire inputs. */
export function createRpcSchemas(z, schemas) {
  const session = z.object({ sessionId: z.string().min(1).max(4096), title: z.string().max(1000).nullable(), status: z.enum(['active', 'archived', 'missing']) }).strict();
  const operationId = z.string().uuid();
  return {
    list: z.object({}).strict(),
    observeFrame: z.discriminatedUnion('type', [
      z.object({ type: z.literal('snapshot'), snapshot: schemas.snapshot,
        limits: z.object({ titleMaxChars: z.number().int().positive(), maxBatchSize: z.number().int().positive(), maxTasks: z.number().int().positive() }).strict() }).strict(),
      z.object({ type: z.literal('error'), code: z.string(), message: z.string() }).strict(),
    ]),
    add: z.object({ operationId, titles: z.array(z.string()).min(1).max(schemas.limits.maxBatchSize) }).strict(),
    create: schemas.create.omit({ requestId: true }).extend({ operationId }).strict(),
    sessions: z.object({ query: z.string().max(200), offset: z.number().int().min(0).max(1000000) }).strict(),
    sessionInfo: z.object({ sessionIds: z.array(z.string().min(1).max(4096)).min(1).max(schemas.limits.maxTasks) }).strict(),
    sessionsOutput: z.object({ items: z.array(session).max(100), hasMore: z.boolean() }).strict(),
    sessionInfoOutput: z.object({ items: z.array(session).max(schemas.limits.maxTasks) }).strict(),
    link: schemas.link.omit({ requestId: true }).extend({ operationId }).strict(),
    complete: schemas.setCompleted.omit({ requestId: true }).extend({ operationId }).strict(),
    delete: schemas.delete.omit({ requestId: true }).extend({ operationId }).strict(),
    update: schemas.update.omit({ requestId: true }).extend({ operationId }).strict(),
    listOutput: z.object({ snapshot: schemas.snapshot, limits: z.object({ titleMaxChars: z.number().int().positive(),
      maxBatchSize: z.number().int().positive(), maxTasks: z.number().int().positive() }).strict() }).strict(),
    mutationOutput: z.object({ operation: z.enum(['add', 'create', 'set-completed', 'update', 'link', 'delete']), taskIds: z.array(z.string()),
      tasks: z.array(schemas.task), committedRevision: z.number().int().nonnegative(), replayed: z.boolean() }).strict(),
    envelope: z.discriminatedUnion('ok', [z.object({ ok: z.literal(true), value: z.unknown() }).strict(),
      z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string(), details: z.record(z.string(), z.unknown()) }).strict() }).strict()]),
  };
}

/** A rejected Host operation is distinct from an uncertain transport outcome. */
export class RpcFailure extends Error {
  constructor(code, diagnostic) { super('Task station operation rejected'); this.code = code; this.diagnostic = diagnostic; this.confirmed = true; }
}
