import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { nextCycleAt, REPEAT_MS, beijingMidnight, cycleStart } from '../shared/recurrence.mjs';
import { projectToday, createTodayClock } from './today.mjs';
import { errorKey } from './messages.mjs';
import { DiagnosticPanel } from './diagnostics.jsx';
import { feedbackFor } from './feedback.mjs';
import { mountDialog } from './dialog.mjs';
import { localDateInput } from './dates.mjs';
import { TaskContent, TaskMoreActions, ChoiceGroup } from './controls.jsx';
import { quickDeadline, executionPreview, editClockPart } from './presentation.mjs';

const beijingTime = iso => new Date(iso).toLocaleString(undefined, { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

function ErrorNotice({ error, pending, busy, onRetry, t }) {
  if (!error) return null;
  const feedback = feedbackFor(error, pending);
  return <div className="uts-error" role="alert"><div className="uts-error-copy"><span>{t(feedback.message)}</span>
    {feedback.hint && <p>{t(feedback.hint)}</p>}</div>
    {feedback.retry && onRetry && <button type="button" disabled={busy} onClick={onRetry}>{t(feedback.action)}</button>}
  </div>;
}

export function TaskStationPage({ store, t }) {
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const stop = store.activate();
    const clock = createTodayClock({ onTick: setNow, onDayChange: () => { void store.refresh({ clearError: false }); } });
    const onFocus = () => { if (document.visibilityState !== 'hidden') { clock.wake(); store.reconnect(); } };
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onFocus);
    window.addEventListener('pageshow', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      clock.stop(); stop(); window.removeEventListener('focus', onFocus); window.removeEventListener('online', onFocus);
      window.removeEventListener('pageshow', onFocus); document.removeEventListener('visibilitychange', onFocus);
    };
  }, [store]);
  const detailed = state.view === 'all';
  const disabled = state.navigating || state.busy || !!state.pending || !!state.editor || !!state.picker || !!state.deletion || state.snapshot === null;
  const allTasks = state.snapshot?.tasks || [];
  const projection = projectToday(allTasks, now);
  const tasks = detailed ? allTasks : projection.today;
  const waitingForCycle = !detailed && projection.staleCycleIds.size > 0;
  const done = tasks.filter(task => task.completed).length;
  const dayLabel = new Date(now).toLocaleDateString(undefined, { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
  return <section className="uts-page" data-testid="task-station" data-view={detailed ? 'all' : 'today'}>
    <div className="uts-content">
      <header className="uts-header"><div className="uts-heading"><h1>{t(detailed ? 'all' : 'todayTitle')}</h1>
        <p>{detailed ? t('manageSubtitle') : `${dayLabel} ${t('beijing')}`}</p></div>
        <div className="uts-header-actions"><button className="uts-view-switch" type="button" disabled={disabled}
          onClick={() => store.setView(detailed ? 'today' : 'all')}>{t(detailed ? 'backToday' : 'all')}</button>
          {detailed && <button className="uts-primary" type="button" disabled={disabled} onClick={() => store.openCreate()}>＋ {t('add')}</button>}</div></header>
      {!state.editor && !state.picker && !state.deletion && <ErrorNotice error={state.error} pending={state.pending} busy={state.busy} onRetry={() => store.retry()} t={t} />}
      <div className="uts-list-head"><h2>{t(detailed ? 'taskList' : 'todayList')}</h2><span className="uts-count" aria-label={`${t('done')} ${done} / ${tasks.length}`}>{t('done')} <strong>{done}</strong> / {tasks.length}</span>
        <button className="uts-refresh" type="button" disabled={state.busy || !!state.pending || state.loading} onClick={() => { setNow(Date.now()); store.refresh(); }}>{t('refresh')}</button></div>
      {waitingForCycle && <p className="uts-cycle-pending" role="status">{t('refreshCycleHint')}</p>}
      {state.snapshot === null ? <div className="uts-empty" role="status">{state.loading ? t('loading') : ''}</div>
        : tasks.length === 0 ? <div className="uts-empty"><div aria-hidden="true">{detailed ? '＋' : '✓'}</div><h3>{t(detailed ? 'emptyTitle' : waitingForCycle ? 'todaySyncing' : 'todayEmpty')}</h3><p>{t(detailed ? 'emptyHint' : waitingForCycle ? 'refreshCycleHint' : 'todayEmptyHint')}</p></div>
        : <TaskRows tasks={tasks} detailed={detailed} state={state} store={store} t={t} now={now} disabled={disabled} staleCycleIds={projection.staleCycleIds} />}
      {!detailed && projection.overdue.length > 0 && <details className="uts-overdue-section"><summary>{t('overdueTasks')} ({projection.overdue.length})</summary>
        <TaskRows tasks={projection.overdue} detailed={false} state={state} store={store} t={t} now={now} disabled={disabled} /></details>}
      {state.linkedError && <div className="uts-error" role="status"><span>{t('sessionInfoFailed')} {t(errorKey(state.linkedError, false))}</span><button type="button" onClick={() => store.refreshLinks()}>{t('retry')}</button></div>}
      {state.picker && <SessionPicker store={store} state={state} t={t} />}
      {state.deletion && <DeleteTaskDialog store={store} state={state} t={t} />}
      {state.editor && <TaskEditor store={store} state={state} t={t} />}
      <footer className="uts-support"><div className="uts-sync" role="status" data-testid="task-station-sync">
        {state.sync === 'stopped' && state.syncError ? t(errorKey(state.syncError, false))
          : state.sync !== 'idle' && t(state.sync === 'live' ? 'syncLive' : state.sync === 'stopped' ? 'syncStopped' : 'syncConnecting')}
        {state.sync === 'stopped' && <button type="button" onClick={() => store.reconnect()}>{t('reconnect')}</button>}
      </div>
      <details className="uts-help"><summary>{t('viewHelp')}</summary><p>{t(detailed ? 'footer' : 'todayFooter')}</p></details>
      <DiagnosticPanel diagnostic={state.diagnostic} revision={state.snapshot?.revision} sync={state.sync} t={t} /></footer>
    </div>
  </section>;
}

function TaskRows({ tasks, detailed, state, store, t, now, disabled, staleCycleIds }) {
  return <ul className={detailed ? 'uts-list' : 'uts-list uts-today-list'}>{tasks.map(task => <li key={task.id} className={task.completed ? 'uts-row uts-completed' : 'uts-row'}>
    <div className="uts-task-body"><label><input type="checkbox" checked={task.completed} disabled={disabled || (!detailed && !!staleCycleIds?.has(task.id))}
      title={!detailed && staleCycleIds?.has(task.id) ? t('refreshCycleHint') : undefined} onChange={event => store.setCompleted(task.id, event.target.checked)} />
      <span className="uts-task-title">{task.title}</span></label>
      <TaskContent content={task.content || ''} t={t} />
      {!task.cycle && task.dueAt && <p className={!task.completed && Date.parse(task.dueAt) < now ? 'uts-deadline uts-overdue' : 'uts-deadline'}>
        {t(!task.completed && Date.parse(task.dueAt) < now ? 'overdue' : 'deadlineLabel')} <time dateTime={task.dueAt}>
          {detailed ? new Date(task.dueAt).toLocaleString(undefined, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : beijingTime(task.dueAt)}</time></p>}
      {task.cycle && <p className="uts-execution">{t('executionLabel')}：{task.execution?.mode === 'time'
        ? `${detailed ? `${t(task.repeat === '7d' ? `executionDay${task.execution.day}` : 'sameDay')} ` : ''}${task.execution.time}` : t('executionFree')}</p>}
      {detailed && task.cycle && <p className="uts-cycle"><span className="uts-tag">{t(`repeat_${task.repeat}`)}</span><br />{t('nextRefresh')} {beijingTime(nextCycleAt(task))} {t('beijing')}</p>}
      {task.linkedSessionId && <div className="uts-task-links">
        <button type="button" className="uts-session-link" disabled={disabled} onClick={() => store.openLinked(task.id)}>
          ↗ {state.linkedSessions[task.linkedSessionId]?.title || `${t('untitledSession')} · ${task.linkedSessionId.slice(0, 8)}`}
          {state.linkedSessions[task.linkedSessionId]?.status === 'missing' ? ` · ${t('sessionUnavailable')}` : state.linkedSessions[task.linkedSessionId]?.status === 'archived' ? ` · ${t('sessionArchivedShort')}` : ''}
        </button></div>}

    </div>
    {detailed && <div className="uts-row-actions"><span className="uts-state">{t(task.cycle ? task.completed ? 'cycleDone' : 'cyclePending' : task.completed ? 'done' : 'pending')}</span>
      <button className="uts-edit" type="button" disabled={disabled} aria-label={`${t('edit')} ${task.title}`} onClick={() => store.openEdit(task.id)}>{t('edit')}</button>
      <TaskMoreActions task={task} store={store} disabled={disabled} t={t} /></div>}
  </li>)}</ul>;
}

function DeleteTaskDialog({ store, state, t }) {
  const ref = useRef(null), { task, baselineRevision, conflicted } = state.deletion;
  const locked = state.busy || !!state.pending;
  const stale = conflicted || state.snapshot?.revision !== baselineRevision;
  useEffect(() => mountDialog(ref.current, document), []);
  return <dialog ref={ref} className="uts-dialog" aria-labelledby="uts-delete-title" onCancel={event => { event.preventDefault(); store.closeDelete(); }}>
    <header><h2 id="uts-delete-title">{t('deleteTitle')}</h2><p>{t('deleteHint')}</p></header>
    <div className="uts-delete-preview"><strong>{task.title}</strong><p>{task.content || t('noContent')}</p>
      {task.repeat !== 'once' && <p className="uts-rule-warning">{t('deleteCycleHint')}</p>}
    </div>
    {stale && <div className="uts-error" role="alert"><span>{t('deleteConflict')}</span><button type="button" disabled={locked} onClick={() => store.reloadDelete()}>{t('reloadTask')}</button></div>}
    <ErrorNotice error={state.error} pending={state.pending} busy={state.busy} onRetry={state.pending ? () => store.retry() : undefined} t={t} />
    {state.error && <DiagnosticPanel diagnostic={state.diagnostic} revision={state.snapshot?.revision} sync={state.sync} t={t} />}
    <footer><button type="button" disabled={locked} autoFocus onClick={() => store.closeDelete()}>{t('cancel')}</button>
      <button className="uts-danger" type="button" disabled={locked || stale} onClick={() => store.confirmDelete()}>{t(state.busy ? 'deleting' : 'confirmDelete')}</button></footer>
  </dialog>;
}

function TaskEditor({ store, state, t }) {
  const ref = useRef(null), composing = useRef(false), editor = state.editor;
  const locked = state.busy || !!state.pending;
  const repeat = editor.values.repeat || 'once';
  const period = REPEAT_MS[repeat];
  const previewStart = !period ? null : repeat === editor.original.repeat && editor.originalCycle
    ? cycleStart({ repeat, cycle: editor.originalCycle }) : repeat === '5h' ? Date.now() : beijingMidnight(Date.now());
  const executionDate = repeat === '5h' || editor.values.executionTime === 'free' ? null
    : executionPreview(previewStart, repeat === '7d' ? Number(editor.values.executionDay) : 1, editor.values.executionTime);
  useEffect(() => mountDialog(ref.current, document), []);
  function field(name) {
    return { id: `uts-field-${name}`, value: editor.values[name], disabled: locked,
      'aria-invalid': !!editor.errors[name], 'aria-describedby': editor.errors[name] ? `uts-error-${name}` : undefined,
      onChange: event => store.setEditorField(name, event.target.value) };
  }
  function fieldError(name) { return editor.errors[name] && <span className="uts-field-error" id={`uts-error-${name}`}>{t(editor.errors[name])}</span>; }
  return <dialog ref={ref} className="uts-dialog" aria-labelledby="uts-editor-title" onCancel={event => { event.preventDefault(); store.closeEditor(); }}>
    <form onSubmit={event => { event.preventDefault(); if (!composing.current) store.saveEditor(); }}
      onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
      onKeyDown={event => { if (event.key === 'Enter' && (composing.current || event.nativeEvent.isComposing || event.keyCode === 229 || event.target.tagName === 'INPUT')) event.preventDefault(); }}>
      <header><h2 id="uts-editor-title">{t(editor.mode === 'create' ? 'add' : 'editTask')}</h2><p>{t('editorHint')}</p></header>
      <section className="uts-fields uts-form-section" aria-labelledby="uts-basic-title"><h3 id="uts-basic-title">{t('basicInfo')}</h3>
        <label htmlFor="uts-field-title">{t('taskName')} <span>{t('required')}</span></label>
        <input {...field('title')} autoFocus maxLength={state.limits?.titleMaxChars || 500} placeholder={t('nameExample')} />{fieldError('title')}
        <label htmlFor="uts-field-content">{t('taskContent')} <span>{t('required')}</span></label>
        <textarea {...field('content')} maxLength={5000} rows={5} placeholder={t('contentExample')} />{fieldError('content')}
        <small>{editor.values.content.length} / 5000</small>
      </section>
      <section className="uts-fields uts-form-section" aria-labelledby="uts-schedule-title"><h3 id="uts-schedule-title">{t('scheduleInfo')}</h3>
        <ChoiceGroup id="uts-task-type" legend={t('taskType')} value={repeat === 'once' ? 'once' : 'cycle'} disabled={locked}
          choices={[{ value: 'once', label: t('repeat_once') }, { value: 'cycle', label: t('repeatCycle') }]}
          onChange={value => store.setEditorField('repeat', value === 'once' ? 'once' : '1d')} />
        {repeat !== 'once' && <ChoiceGroup id="uts-field-repeat" legend={t('repeatInterval')} value={repeat} disabled={locked}
          choices={['5h', '1d', '7d'].map(value => ({ value, label: t(`repeat_${value}`) }))} onChange={value => store.setEditorField('repeat', value)} />}
        {editor.mode === 'edit' && repeat !== editor.original.repeat && <p className="uts-rule-warning" role="status">{t('repeatChangeWarning')}</p>}
        <label htmlFor={repeat === 'once' ? 'uts-field-dueLocal' : 'uts-field-executionTime'}>{t(repeat === 'once' ? 'deadlineLabel' : 'executionLabel')} <span>{t('optional')}</span></label>
        {repeat === 'once' ? <><div className="uts-date-shortcuts"><button type="button" disabled={locked} onClick={() => store.setEditorField('dueLocal', quickDeadline(editor.values.dueLocal, 0))}>{t('todayShortcut')}</button>
          <button type="button" disabled={locked} onClick={() => store.setEditorField('dueLocal', quickDeadline(editor.values.dueLocal, 1))}>{t('tomorrowShortcut')}</button></div>
          <div className="uts-date-field uts-deadline-picker">
          <input {...field('dueLocal')} type="date" value={editor.values.dueLocal.split('T')[0]} min="1000-01-01" max="9999-12-31" aria-label={t('deadlineDate')}
            onChange={event => store.setEditorField('dueLocal', event.target.value ? `${event.target.value}T${editor.values.dueLocal.split('T')[1] || localDateInput(new Date().toISOString()).slice(11)}` : '')} />
          <ClockSelect id="uts-deadline-time" value={editor.values.dueLocal.split('T')[1] || ''} disabled={locked || !editor.values.dueLocal} error={editor.errors.dueLocal} t={t}
            onChange={value => store.setEditorField('dueLocal', `${editor.values.dueLocal.split('T')[0]}T${value}`)} />
          <button type="button" disabled={locked || !editor.values.dueLocal} onClick={() => store.setEditorField('dueLocal', '')}>{t('clearDeadline')}</button></div>
          {fieldError('dueLocal')}<small>{t('localTimeHint')}</small></>
          : <><div className="uts-date-field">
            {repeat === '7d' && <select {...field('executionDay')} aria-label={t('executionDate')} disabled={locked || editor.values.executionTime === 'free'}>
              {[1, 2, 3, 4, 5, 6, 7].map(day => <option key={day} value={String(day)}>{t(`executionDay${day}`)}</option>)}
            </select>}
            {repeat === '1d' && editor.values.executionTime !== 'free' && <span className="uts-date-prefix">{t('sameDay')}</span>}
            <ClockSelect id="uts-field-executionTime" value={repeat === '5h' ? 'free' : editor.values.executionTime} disabled={locked || repeat === '5h'} error={editor.errors.executionTime} errorId="uts-error-executionTime" allowFree t={t} onChange={value => store.setEditorField('executionTime', value)} />
          </div>{fieldError('executionTime')}
          <small>{t(repeat === '5h' ? 'fiveHourFreeHint' : editor.values.executionTime === 'free' ? 'freeShortHint' : 'timedShortHint')}</small>
          {executionDate && <p className="uts-execution-preview" role="status">{t('executionPreview')} {beijingTime(executionDate)} {t('beijing')}</p>}
          <details className="uts-rule-details"><summary>{t('ruleDetails')}</summary><p>{t('executionHint')}</p><p>{t('repeatHint')}</p>
            <p>{t('currentCycle')} {beijingTime(previewStart)} — {beijingTime(previewStart + period)} {t('beforeBoundary')}</p></details></>}
      </section>
      <ErrorNotice error={state.error} pending={state.pending} busy={state.busy} onRetry={state.pending ? () => store.retry() : undefined} t={t} />
      {state.error && <DiagnosticPanel diagnostic={state.diagnostic} revision={state.snapshot?.revision} sync={state.sync} t={t} />}
      {editor.conflicted && <div className="uts-error" role="alert"><span>{t('editConflict')}</span>
        <button type="button" disabled={locked} onClick={() => store.reloadEditor()}>{t('reloadEdit')}</button></div>}
      {editor.confirmDiscard ? <div className="uts-discard" role="alert"><p>{t('discardHint')}</p>
        <button type="button" onClick={() => store.keepEditing()}>{t('keepEditing')}</button>
        <button type="button" onClick={() => store.closeEditor(true)}>{t('discard')}</button></div>
        : <footer><button type="button" disabled={locked} onClick={() => store.closeEditor()}>{t('cancel')}</button>
          <button className="uts-primary" type="submit" disabled={locked || editor.conflicted}>{t(state.busy ? 'saving' : editor.mode === 'create' ? 'confirmAdd' : 'saveChanges')}</button></footer>}
    </form>
  </dialog>;
}

function SessionPicker({ store, state, t }) {
  const ref = useRef(null), picker = state.picker, locked = state.busy || !!state.pending;
  useEffect(() => mountDialog(ref.current, document), []);
  return <dialog ref={ref} className="uts-dialog" aria-labelledby="uts-picker-title" onCancel={event => { event.preventDefault(); store.closeLinkPicker(); }}>
    <header><h2 id="uts-picker-title">{t('chooseSession')}</h2><p>{t('sessionPickerHint')}</p></header>
    <form className="uts-session-search" onSubmit={event => { event.preventDefault(); store.searchSessions(); }}>
      <label className="uts-sr" htmlFor="uts-session-query">{t('searchSessions')}</label>
      <input id="uts-session-query" autoFocus value={picker.query} maxLength={200} placeholder={t('searchSessions')} disabled={locked}
        onChange={event => store.setSessionQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault(); }} />
      <button type="submit" disabled={locked || picker.loading}>{t('search')}</button>
    </form>
    {picker.loading && <p role="status">{t('loadingSessions')}</p>}
    <ErrorNotice error={picker.loadError} busy={locked} onRetry={() => store.searchSessions()} t={t} />
    <ErrorNotice error={state.error} pending={state.pending} busy={state.busy} onRetry={state.pending ? () => store.retry() : undefined} t={t} />
    {picker.conflicted && <div className="uts-error" role="alert"><span>{t('linkConflict')}</span><button type="button" disabled={locked} onClick={() => store.reloadLinkPicker()}>{t('reloadSessions')}</button></div>}
    <ul className="uts-session-options">{picker.items.map(item => <li key={item.sessionId}><button type="button" disabled={locked || picker.loading || picker.conflicted}
      onClick={() => store.linkSession(picker.taskId, item.sessionId)}><strong>{item.title || t('untitledSession')}</strong><small>{item.sessionId.slice(0, 12)}</small><span>{t('linkThisSession')}</span></button></li>)}</ul>
    {!picker.items.length && !picker.loading && !picker.loadError && <p className="uts-session-empty">{t('noSessions')}</p>}
    {picker.hasMore && <button type="button" disabled={locked || picker.loading} onClick={() => store.moreSessions()}>{t('moreSessions')}</button>}
    {(state.error || picker.loadError) && <DiagnosticPanel diagnostic={state.diagnostic} revision={state.snapshot?.revision} sync={state.sync} t={t} />}
    <footer><button type="button" disabled={locked} onClick={() => store.closeLinkPicker()}>{t('cancel')}</button></footer>
  </dialog>;
}

// Recurring hour choice retains Flexible in the time field; numeric inputs support direct minute entry.
function ClockSelect({ id, value, disabled, error, errorId = 'uts-error-dueLocal', allowFree = false, onChange, t }) {
  const free = value === 'free', [hour = '', minute = ''] = free ? [] : value.split(':');
  const pad = value => value === '' ? '' : String(value).padStart(2, '0');
  const invalid = { 'aria-invalid': !!error, 'aria-describedby': error ? errorId : undefined };
  return <div className="uts-clock-picker">
    {allowFree ? <select id={id} value={free ? 'free' : hour} disabled={disabled} aria-label={t('clockHour')} {...invalid}
      onChange={event => onChange(event.target.value === 'free' ? 'free' : `${event.target.value}:${minute || '00'}`)}>
      <option value="free">{t('executionFree')}</option>
      {!free && !hour && <option value="">—</option>}
      {Array.from({ length: 24 }, (_, h) => <option key={h} value={pad(h)}>{pad(h)} {t('hourUnit')}</option>)}
    </select> : <input id={id} type="number" min="0" max="23" step="1" inputMode="numeric" value={hour} placeholder="—" disabled={disabled}
      aria-label={t('hourOnly')} {...invalid} onChange={event => onChange(editClockPart(value, 'hour', event.target.value))}
      onBlur={event => onChange(editClockPart(value, 'hour', event.target.value, true))} />}
    <span aria-hidden="true">:</span>
    <input type="number" min="0" max="59" step="1" inputMode="numeric" value={free ? '' : minute} placeholder="—" disabled={disabled || free || !value}
      aria-label={t('clockMinute')} {...invalid} onChange={event => onChange(editClockPart(value, 'minute', event.target.value))}
      onBlur={event => onChange(editClockPart(value, 'minute', event.target.value, true))} />
  </div>;
}
