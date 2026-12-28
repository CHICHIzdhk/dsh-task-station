import React, { useEffect, useId, useRef, useState } from 'react';
import { contentPreview } from './presentation.mjs';

export function TaskContent({ content, t }) {
  const [expanded, setExpanded] = useState(false), id = useId();
  const preview = contentPreview(content);
  useEffect(() => setExpanded(false), [content]);
  return <div className="uts-content-block"><p className="uts-task-content" id={id}>{content ? expanded ? content : preview.text : t('noContent')}</p>
    {preview.expandable && <button className="uts-content-toggle" type="button" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>{t(expanded ? 'collapseContent' : 'expandContent')}</button>}
  </div>;
}

/** Native disclosure + ordinary buttons keep Tab/Enter/Space usable without a custom menu framework. */
export function TaskMoreActions({ task, store, disabled, t }) {
  const ref = useRef(null), [open, setOpen] = useState(false);
  const close = (restore = false) => { if (ref.current) { ref.current.open = false; if (restore) ref.current.querySelector('summary')?.focus({ preventScroll: true }); } };
  useEffect(() => { if (disabled) close(); }, [disabled]);
  useEffect(() => {
    if (!open) return;
    const outside = event => { if (!ref.current?.contains(event.target)) close(); };
    const escape = event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); } };
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);
  const action = run => () => { if (!disabled) { close(true); run(); } };
  return <details ref={ref} name="uts-task-actions" className="uts-more" onToggle={event => setOpen(event.currentTarget.open)}
    onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close(); }}>
    <summary aria-label={`${t('moreActions')} ${task.title}`} aria-disabled={disabled} onClick={event => { if (disabled) event.preventDefault(); }}
      onKeyDown={event => { if (disabled && ['Enter', ' '].includes(event.key)) event.preventDefault(); }}>⋯</summary>
    <div className="uts-menu-items">
      <button type="button" disabled={disabled} onClick={action(() => store.openLinkPicker(task.id))}>{t(task.linkedSessionId ? 'changeSession' : 'linkSession')}</button>
      {task.linkedSessionId && <button type="button" disabled={disabled} onClick={action(() => store.linkSession(task.id, null))}>{t('unlinkSession')}</button>}
      <button className="uts-delete" type="button" disabled={disabled} onClick={action(() => store.openDelete(task.id))}>{t('deleteTask')}</button>
    </div>
  </details>;
}

export function ChoiceGroup({ id, legend, value, choices, disabled, onChange }) {
  return <fieldset id={id} className="uts-choices" disabled={disabled}><legend>{legend}</legend><div>
    {choices.map(choice => <label key={choice.value}><input type="radio" name={id} value={choice.value} checked={value === choice.value} onChange={() => onChange(choice.value)} /><span>{choice.label}</span></label>)}
  </div></fieldset>;
}
