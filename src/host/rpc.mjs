import { codes, TaskStationError, checkSignal } from '../shared/errors.mjs';
import { createRpcSchemas } from '../shared/rpc.mjs';
import { uiIdentity } from './identity.mjs';
import { createDiagnostic } from '../shared/diagnostics.mjs';

export function createRpcHandler(service, z, schemas) {
  const wire = createRpcSchemas(z, schemas);
  return async (endpoint, payload, signal, peer) => {
    if (peer.principal.kind !== 'owner') return { ok: false, error: {
      code: 'task-station/forbidden', message: 'Owner required', details: {},
    } };
    try {
      checkSignal(signal);
      const spec = wire[endpoint];
      if (!['list', 'add', 'create', 'complete', 'update', 'link', 'delete', 'sessions', 'sessionInfo'].includes(endpoint)) throw new TaskStationError(codes.invalidInput, 'Unknown task station operation');
      const parsed = spec.safeParse(payload);
      if (!parsed.success) throw new TaskStationError(codes.invalidInput, 'Invalid task station request');
      if (endpoint === 'list') return { ok: true, value: { snapshot: await service.list(), limits: schemas.limits } };
      if (endpoint === 'sessions') return { ok: true, value: await service.sessionChoices(parsed.data, { signal }) };
      if (endpoint === 'sessionInfo') return { ok: true, value: await service.sessionInfo(parsed.data, { signal }) };
      const { operationId, ...args } = parsed.data;
      const { requestId, actor } = uiIdentity(operationId);
      const input = { requestId, ...args };
      const value = endpoint === 'add'
        ? await service.addTasks(input, actor, { signal })
        : endpoint === 'create' ? await service.createTasks(input, actor, { signal })
        : endpoint === 'complete' ? await service.setCompleted(input, actor, { signal })
        : endpoint === 'link' ? await service.linkSession(input, actor, { signal })
        : endpoint === 'delete' ? await service.deleteTask(input, actor, { signal })
        : await service.updateTask(input, actor, { signal });
      return { ok: true, value };
    } catch (error) {
      const code = error instanceof TaskStationError ? error.code : codes.unexpected;
      return { ok: false, error: { code, message: 'Task operation failed',
        details: { diagnostic: createDiagnostic(error, { code, operation: endpoint }) } } };
    }
  };
}
