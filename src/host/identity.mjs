import { codes, TaskStationError } from '../shared/errors.mjs';

/** Host adapters call these helpers; neither actor nor tool request identity is a model parameter. */
export function toolIdentity(toolName, exec) {
  if (!exec?.agent?.session?.id || !exec.callId) {
    throw new TaskStationError(codes.invalidInput, 'An active agent session and tool call identity are required');
  }
  return {
    requestId: `tool:${JSON.stringify([exec.agent.session.id, exec.callId, toolName])}`,
    actor: { actorScope: 'tool', sourceSessionId: exec.agent.session.id },
  };
}

export function uiIdentity(operationId) {
  return { requestId: `ui:${JSON.stringify([operationId])}`, actor: { actorScope: 'ui' } };
}
