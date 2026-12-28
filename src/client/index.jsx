import React from 'react';
import { z } from 'zod';
import { createSchemas } from '../shared/schemas.mjs';
import { RPC_CHANNEL, createRpcSchemas, RpcFailure } from '../shared/rpc.mjs';
import { createTaskStore } from './store.mjs';
import { createSnapshotObserver } from './observe.mjs';
import { TaskStationPage } from './page.jsx';
import { messages } from './messages.mjs';
import stylesheet from './page.css';
import { codes } from '../shared/errors.mjs';
import { TransportFailure, transportFailure } from '../shared/diagnostics.mjs';
import { TaskStationBoundary } from './diagnostics.jsx';

export const name = 'user-task-station-client';
export const inject = ['slots', 'locale', 'connection', 'uiWorkspace', 'sessions', 'workspaces', 'layout'];
export function apply(ctx) {
  const wire = createRpcSchemas(z, createSchemas(z));
  const store = createTaskStore(async (endpoint, payload, signal) => {
    let raw;
    try { raw = await ctx.connection.rpc.call(RPC_CHANNEL, endpoint, payload, signal); }
    catch (error) {
      if (signal?.aborted) throw error;
      // Connection owns the HTTP bridge; never infer a missing task from an opaque transport error.
      throw transportFailure(error);
    }
    const envelope = wire.envelope.safeParse(raw);
    if (!envelope.success) throw new TransportFailure(codes.invalidResponse);
    if (!envelope.data.ok) throw new RpcFailure(envelope.data.error.code, envelope.data.error.details.diagnostic);
    const value = (endpoint === 'list' ? wire.listOutput : endpoint === 'sessions' ? wire.sessionsOutput : endpoint === 'sessionInfo' ? wire.sessionInfoOutput : wire.mutationOutput).safeParse(envelope.data.value);
    if (!value.success) throw new TransportFailure(codes.invalidResponse);
    return value.data;
  }, { observe: createSnapshotObserver(wire.observeFrame, globalThis.__DSH_TRANSPORT__?.fetch),
    navigateSession: sessionId => ctx.uiWorkspace.openSession(sessionId),
    restoreTaskPanel: sessionId => { if (ctx.uiWorkspace.selection.getSnapshot().sessionId === sessionId) ctx.layout.selectPanel('user-task-station'); },
  });
  ctx.effect(() => {
    let timer;
    const changed = () => { clearTimeout(timer); timer = setTimeout(() => { if (store.getState().linkedStatus !== 'idle') void store.refreshLinks({ visibleOnly: true }); }, 250); };
    const a = ctx.sessions.list.subscribe(changed), b = ctx.workspaces.list.subscribe(changed);
    return () => { clearTimeout(timer); a(); b(); };
  });
  ctx.effect(() => () => store.dispose());
  ctx.effect(() => ctx.locale.register('user-task-station', messages));
  ctx.effect(() => {
    const style = document.createElement('style'); style.textContent = stylesheet; document.head.append(style);
    return () => style.remove();
  });
  function Page({ t }) { return <TaskStationBoundary t={t}><TaskStationPage store={store} t={t} /></TaskStationBoundary>; }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'user-task-station', locale: 'user-task-station' }, Page));
  const t = ctx.locale.bind('user-task-station');
  // The sidebar supplies icon size and owns the shared label font and spacing.
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'user-task-station', order: -15,
    locale: 'user-task-station', label: () => t('title') }, ({ size = 16 }) => <svg aria-hidden="true" focusable="false" width={size} height={size} viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"
    style={{ display: 'block', flexShrink: 0 }}>
    <rect x="2" y="2" width="20" height="20" rx="3" /><path d="m7 12 3.25 3.25L17 8.5" />
  </svg>));
}
