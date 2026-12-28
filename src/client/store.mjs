import { sameExecution, validateExecution } from '../shared/execution.mjs';
import { deadlineFromLocal, localDateInput } from './dates.mjs';
import { cycleKey } from '../shared/recurrence.mjs';
import { projectToday } from './today.mjs';
import { RpcFailure } from '../shared/rpc.mjs';
import { codes } from '../shared/errors.mjs';
import { createDiagnostic } from '../shared/diagnostics.mjs';

/** View state survives panel navigation; Host snapshots remain authoritative. */
export function createTaskStore(call, { newId = () => globalThis.crypto.randomUUID(), observe, navigateSession, restoreTaskPanel, now = () => Date.now() } = {}) {
  let state = { view: 'today', snapshot: null, limits: null, draft: '', editor: null, picker: null, deletion: null, linkedSessions: {}, linkedStatus: 'idle', linkedError: null, navigating: false, loading: false, busy: false, error: null, pending: null, sync: 'idle', syncError: null, diagnostic: null };
  const listeners = new Set();
  let readVersion = 0, disposed = false, readAbort;
  const mutationAbort = new AbortController();
  let linkVersion = 0, linkAbort, pickerVersion = 0, pickerAbort;
  let viewers = 0, observeAbort, observeVersion = 0;
  const update = patch => { if (!disposed) { state = { ...state, ...patch }; for (const listener of listeners) listener(); } };
  function accept(value) {
    if (state.snapshot === null || value.snapshot.revision >= state.snapshot.revision) { update({ snapshot: value.snapshot, limits: value.limits }); void refreshLinks(); }
  }
  async function refreshLinks({ visibleOnly = false } = {}) {
    if (disposed || (visibleOnly && !viewers)) return;
    const tasks = state.snapshot?.tasks || [];
    const today = state.view === 'all' ? null : projectToday(tasks, now());
    const displayed = today ? [...today.today, ...today.overdue] : tasks;
    const ids = [...new Set(displayed.map(task => task.linkedSessionId).filter(Boolean))];
    const version = ++linkVersion; linkAbort?.abort(); linkAbort = new AbortController();
    if (!ids.length) { update({ linkedSessions: {}, linkedStatus: 'idle', linkedError: null }); return; }
    update({ linkedStatus: 'loading' });
    try {
      const value = await call('sessionInfo', { sessionIds: ids }, linkAbort.signal);
      if (!disposed && version === linkVersion) update({ linkedSessions: Object.fromEntries(value.items.map(item => [item.sessionId, item])), linkedStatus: 'ready', linkedError: null });
    } catch (error) { if (!disposed && version === linkVersion) update({ linkedStatus: 'error', linkedError: error.code || codes.connection,
      diagnostic: createDiagnostic(error, { operation: 'sessionInfo' }) }); }
  }
  async function loadChoices(append = false) {
    if (!state.picker || state.busy || state.pending) return;
    const version = ++pickerVersion; pickerAbort?.abort(); pickerAbort = new AbortController();
    const query = state.picker.query, offset = append ? state.picker.offset : 0;
    update({ picker: { ...state.picker, loading: true, loadError: null } });
    try {
      const value = await call('sessions', { query, offset }, pickerAbort.signal);
      if (disposed || version !== pickerVersion || !state.picker) return;
      const items = append ? [...state.picker.items, ...value.items] : value.items;
      update({ picker: { ...state.picker, items: [...new Map(items.map(item => [item.sessionId, item])).values()], offset: offset + value.items.length,
        hasMore: value.hasMore, loading: false, loadError: null } });
    } catch (error) { if (!disposed && version === pickerVersion && state.picker) update({ picker: { ...state.picker, loading: false, loadError: error.code || codes.connection },
      diagnostic: createDiagnostic(error, { operation: 'sessions' }) }); }
  }
  function stopObserving() { ++observeVersion; observeAbort?.abort(); observeAbort = undefined; update({ sync: 'idle' }); }
  function startObserving() {
    stopObserving();
    if (!observe || disposed || !viewers) return;
    const version = observeVersion, abort = observeAbort = new AbortController();
    const current = () => !disposed && version === observeVersion && !abort.signal.aborted;
    Promise.resolve().then(() => {
      if (!current()) return;
      return observe({ signal: abort.signal,
        onSnapshot(value) { if (current()) accept(value); },
        onStatus(sync, error) { if (current()) update({ sync, syncError: error?.code || null,
          ...error ? { diagnostic: createDiagnostic(error, { operation: 'observe' }) } : {} }); },
      });
    }).catch(error => { if (current()) update({ sync: 'stopped', syncError: codes.unexpected, diagnostic: createDiagnostic(error, { operation: 'observe' }) }); });
  }
  async function refresh({ internal = false, clearError = true } = {}) {
    if (disposed || (state.busy && !internal)) return;
    const version = ++readVersion;
    readAbort?.abort(); readAbort = new AbortController();
    update({ loading: true, ...(clearError ? { error: null } : {}) });
    try {
      const value = await call('list', {}, readAbort.signal);
      if (disposed || version !== readVersion) return;
      accept(value);
      update({ loading: false });
      return true;
    } catch (error) {
      if (!disposed && version === readVersion) update({ error: error.code || 'read-failed', loading: false,
        diagnostic: createDiagnostic(error, { operation: 'list', code: error.code || 'read-failed' }) });
      return false;
    }
  }
  async function send(operation) {
    if (disposed || state.busy) return;
    // A pending transport result is retried verbatim, including its operation ID.
    update({ busy: true, error: null, pending: operation });
    ++readVersion; readAbort?.abort();
    let committed = false;
    try {
      await call(operation.endpoint, operation.payload, mutationAbort.signal);
      committed = true;
      update({ pending: null, ...(operation.endpoint === 'add' ? { draft: '' } : {}) });
      if (operation.endpoint === 'link') { ++pickerVersion; pickerAbort?.abort(); }
      if (await refresh({ internal: true }) === false) update({ error: 'saved-refresh-failed' });
      return true;
    } catch (error) {
      const uncertain = !error.confirmed || error.code === codes.unknown;
      update({ error: error.code || 'transport-uncertain', pending: uncertain ? operation : null,
        diagnostic: createDiagnostic(error, { operation: operation.endpoint, code: error.code || 'transport-uncertain' }) });
      if (!uncertain) {
        if (state.deletion && [codes.conflict, codes.cycleConflict, codes.notFound].includes(error.code)) update({ deletion: { ...state.deletion, conflicted: true } });
        if (state.picker && error.code === codes.conflict) update({ picker: { ...state.picker, conflicted: true } });
        if (state.editor && [codes.conflict, codes.cycleConflict].includes(error.code)) update({ editor: { ...state.editor, conflicted: true } });
        await refresh({ internal: true, clearError: false });
      }
      return false;
    } finally {
      // Enable the opener in the same render that unmounts the dialog, so focus can return after a successful save.
      update({ busy: false, loading: false, ...(committed ? operation.endpoint === 'link' ? { picker: null }
        : operation.endpoint === 'delete' ? { deletion: null }
        : ['create', 'update'].includes(operation.endpoint) ? { editor: null } : {} : {}) });
    }
  }
  function openEditor(task) {
    if (!state.snapshot || state.busy || state.pending || state.deletion || state.picker || state.navigating) return;
    const values = { title: task?.title || '', content: task?.content || '', dueLocal: localDateInput(task?.dueAt), executionTime: task?.execution?.mode === 'time' ? task.execution.time : 'free', executionDay: String(task?.execution?.day || 1), repeat: task?.repeat || 'once' };
    update({ view: 'all', error: null, editor: { mode: task ? 'edit' : 'create', taskId: task?.id, values,
      original: { ...values }, originalExecution: task?.execution ?? (task?.repeat && task.repeat !== 'once' ? { mode: 'free' } : null), originalDueAt: task?.dueAt ?? null, originalCycle: task?.cycle ?? null, baselineRevision: state.snapshot.revision, errors: {}, conflicted: false, confirmDiscard: false } });
  }
  function editorDirty(editor) { return Object.keys(editor.values).some(key => editor.values[key] !== editor.original[key]); }
  return {
    getState: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    refresh,
    setView(view) {
      if (disposed || !['today', 'all'].includes(view) || state.busy || state.pending || state.editor || state.picker || state.deletion || state.navigating) return false;
      update({ view });
      void refreshLinks();
      return true;
    },
    refreshLinks,
    openLinkPicker(taskId) {
      if (!state.snapshot || state.editor || state.deletion || state.busy || state.pending || state.navigating) return;
      update({ view: 'all', error: null, picker: { taskId, baselineRevision: state.snapshot.revision, query: '', items: [], offset: 0, hasMore: false, loading: false, conflicted: false, loadError: null } });
      return loadChoices();
    },
    setSessionQuery(query) { if (state.picker && !state.busy && !state.pending) {
      ++pickerVersion; pickerAbort?.abort(); update({ picker: { ...state.picker, query, items: [], offset: 0, hasMore: false, loadError: null, loading: false } });
    } },
    searchSessions() { return loadChoices(); },
    moreSessions() { return loadChoices(true); },
    closeLinkPicker() { if (!state.busy && !state.pending) { ++pickerVersion; pickerAbort?.abort(); update({ picker: null, error: null }); } },
    reloadLinkPicker() { if (state.picker && !state.busy && !state.pending) {
      update({ error: null, picker: { ...state.picker, baselineRevision: state.snapshot.revision, conflicted: false } }); return loadChoices();
    } },
    linkSession(taskId, linkedSessionId) {
      if (!state.snapshot || state.busy || state.pending || state.deletion || state.picker?.conflicted) return;
      return send({ endpoint: 'link', payload: { operationId: newId(), taskId, linkedSessionId,
        expectedRevision: state.picker?.taskId === taskId ? state.picker.baselineRevision : state.snapshot.revision } });
    },
    async openLinked(taskId) {
      if (state.busy || state.pending || state.navigating) return;
      const sessionId = state.snapshot?.tasks.find(task => task.id === taskId)?.linkedSessionId;
      if (!sessionId) return;
      update({ navigating: true, error: null });
      let revealed = false;
      async function check() {
        const value = await call('sessionInfo', { sessionIds: [sessionId] }, mutationAbort.signal), item = value.items[0];
        if (!item || item.status === 'missing') throw new RpcFailure(codes.sessionMissing);
        if (item.status === 'archived') throw new RpcFailure(codes.sessionArchived);
      }
      try {
        await check();
        if (disposed) return;
        if (!navigateSession) throw new RpcFailure(codes.serviceUnavailable);
        await navigateSession(sessionId); revealed = true;
        // Reconcile a delete/archive racing navigation. Restore only if this navigation is still current.
        await check();
      } catch (error) {
        if (revealed && !disposed) restoreTaskPanel?.(sessionId);
        update({ error: error.code || codes.unexpected, diagnostic: createDiagnostic(error, { operation: 'openSession' }) });
        void refreshLinks();
      } finally { update({ navigating: false }); }
    },
    activate() {
      if (disposed) return () => {};
      if (++viewers === 1) {
        if (!state.editor && !state.picker && !state.deletion && !state.pending) update({ view: 'today' });
        startObserving(); void refresh();
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        if (--viewers === 0) { stopObserving(); ++readVersion; readAbort?.abort(); update({ loading: false }); }
      };
    },
    reconnect() { if (!disposed && viewers) { startObserving(); return refresh({ clearError: false }); } },
    openCreate() { openEditor(); },
    openEdit(taskId) { const task = state.snapshot?.tasks.find(item => item.id === taskId); if (task) openEditor(task); },
    setEditorField(field, value) {
      if (!state.editor || state.busy || state.pending || !['title', 'content', 'dueLocal', 'executionTime', 'executionDay', 'repeat'].includes(field)) return;
      const editor = state.editor;
      if (editor.values.repeat === '5h' && ['executionTime', 'executionDay'].includes(field)) return;
      const values = { ...editor.values, [field]: value };
      if (field === 'repeat') {
        if (value === '5h') { values.executionTime = 'free'; values.executionDay = '1'; }
        if (value === '1d') values.executionDay = '1';
      }
      update({ editor: { ...editor, values, errors: {}, confirmDiscard: false } });
    },
    closeEditor(force = false) {
      if (!state.editor || state.busy || state.pending) return;
      if (!force && editorDirty(state.editor)) return update({ editor: { ...state.editor, confirmDiscard: true } });
      update({ editor: null, error: null });
    },
    keepEditing() { if (state.editor) update({ editor: { ...state.editor, confirmDiscard: false } }); },
    reloadEditor() { if (state.editor?.mode === 'edit' && !state.busy && !state.pending) {
      const task = state.snapshot?.tasks.find(item => item.id === state.editor.taskId);
      if (task) openEditor(task); else update({ error: codes.notFound });
    } },
    saveEditor() {
      const editor = state.editor;
      if (!editor || state.busy || state.pending || editor.conflicted) return;
      const { title, content, dueLocal, executionTime, executionDay, repeat } = editor.values, errors = {};
      if (!title.trim() || title.trim().length > (state.limits?.titleMaxChars || 500)) errors.title = 'requiredTitle';
      if (!content.trim() || content.trim().length > 5000) errors.content = 'requiredContent';
      let dueAt = null, execution = null;
      if (repeat === 'once') {
        try { dueAt = dueLocal === editor.original.dueLocal ? editor.originalDueAt : deadlineFromLocal(dueLocal); }
        catch { errors.dueLocal = 'invalidDeadline'; }
      } else {
        execution = repeat === '5h' || executionTime === 'free' ? { mode: 'free' }
          : { mode: 'time', time: executionTime, day: repeat === '1d' ? 1 : Number(executionDay) };
        try { validateExecution(repeat, execution); } catch { errors.executionTime = 'invalidExecution'; }
      }
      if (Object.keys(errors).length) return update({ editor: { ...editor, errors } });
      if (editor.mode === 'create') return send({ endpoint: 'create', payload: { operationId: newId(), tasks: [{ title: title.trim(), content: content.trim(), dueAt, repeat, execution }] } });
      const patch = {};
      if (!sameExecution(execution, editor.originalExecution)) patch.execution = execution;
      if (repeat !== editor.original.repeat) patch.repeat = repeat;
      if (title.trim() !== editor.original.title) patch.title = title.trim();
      if (content !== editor.original.content) patch.content = content.trim();
      if (dueAt !== editor.originalDueAt) patch.dueAt = dueAt;
      if (!Object.keys(patch).length) { update({ editor: null }); return Promise.resolve(true); }
      return send({ endpoint: 'update', payload: { operationId: newId(), taskId: editor.taskId, patch, expectedRevision: editor.baselineRevision } });
    },
    openDelete(taskId) {
      if (!state.snapshot || state.busy || state.pending || state.editor || state.picker || state.deletion || state.navigating) return;
      const task = state.snapshot.tasks.find(item => item.id === taskId);
      if (task) update({ view: 'all', error: null, deletion: { task: structuredClone(task), baselineRevision: state.snapshot.revision, conflicted: false } });
    },
    closeDelete() { if (!state.busy && !state.pending) update({ deletion: null, error: null }); },
    reloadDelete() {
      if (!state.deletion || state.busy || state.pending) return;
      const task = state.snapshot?.tasks.find(item => item.id === state.deletion.task.id);
      if (task) update({ error: null, deletion: { task: structuredClone(task), baselineRevision: state.snapshot.revision, conflicted: false } });
      else update({ error: codes.notFound, deletion: { ...state.deletion, conflicted: true } });
    },
    confirmDelete() {
      if (!state.deletion || state.busy || state.pending || state.deletion.conflicted) return;
      if (state.snapshot.revision !== state.deletion.baselineRevision) {
        update({ error: codes.conflict, deletion: { ...state.deletion, conflicted: true } }); return;
      }
      return send({ endpoint: 'delete', payload: { operationId: newId(), taskId: state.deletion.task.id, expectedRevision: state.deletion.baselineRevision, confirmed: true } });
    },
    setDraft(draft) { if (!state.busy && !state.pending) update({ draft }); },
    add() {
      if (!state.snapshot || state.busy || state.pending || !state.draft.trim()) return;
      return send({ endpoint: 'add', payload: { operationId: newId(), titles: [state.draft.trim()] } });
    },
    setCompleted(taskId, completed) {
      if (!state.snapshot || state.busy || state.pending || state.deletion) return;
      return send({ endpoint: 'complete', payload: { operationId: newId(), taskIds: [taskId], completed, expectedRevision: state.snapshot.revision, expectedCycles: { [taskId]: cycleKey(state.snapshot.tasks.find(task => task.id === taskId)) } } });
    },
    retry() { return state.pending ? send(state.pending) : refresh(); },
    dispose() { ++linkVersion; ++pickerVersion; linkAbort?.abort(); pickerAbort?.abort(); stopObserving(); disposed = true; ++readVersion; readAbort?.abort(); mutationAbort.abort(); listeners.clear(); },
  };
}
