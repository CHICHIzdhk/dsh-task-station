import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { z } from 'zod';
import { openTaskStation } from './service.mjs';
import { createSchemas } from '../shared/schemas.mjs';
import { RPC_CHANNEL, OBSERVE_PATH } from '../shared/rpc.mjs';
import { createRpcHandler } from './rpc.mjs';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { createTaskTools } from './tools.mjs';
import { createObserveHandler } from './observe.mjs';

import { createSessionCatalog } from './sessions.mjs';

export const name = 'user-task-station';
export const inject = ['connection', 'webServer', 'storageDomain', 'tools', 'sessionQuery', 'sessions', 'sessionProjections', 'workspaceRegistry'];
export async function apply(ctx, config = {}) {
  const service = await openTaskStation({ storageDomain: ctx.storageDomain, defineDomain, domainTable, z, config, sessionCatalog: createSessionCatalog({ sessionQuery: ctx.sessionQuery, sessions: ctx.sessions, sessionProjections: ctx.sessionProjections, workspaceRegistry: ctx.workspaceRegistry }) });
  ctx.effect(() => () => service.close());
  ctx.effect(() => ctx.connection.rpc.handle(RPC_CHANNEL, createRpcHandler(service, z, createSchemas(z, config))));
  ctx.connection.fetch.register({ path: OBSERVE_PATH, methods: ['GET'], fetch: createObserveHandler(service, createSchemas(z, config)) });
  for (const tool of createTaskTools(service, { defineTool, z, schemas: createSchemas(z, config) })) ctx.tools.register(tool);
}
