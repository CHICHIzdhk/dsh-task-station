import React, { useState } from 'react';
import { createDiagnostic, formatDiagnostic } from '../shared/diagnostics.mjs';
import { PLUGIN_VERSION } from '../shared/version.mjs';

export function DiagnosticPanel({ diagnostic, revision, sync, t }) {
  const [status, setStatus] = useState('');
  const [idle] = useState(() => createDiagnostic(undefined, { operation: 'status', code: 'none' }));
  const text = formatDiagnostic(diagnostic || idle, { revision, sync });
  return <details className="uts-diagnostic" data-testid="task-station-diagnostics">
    <summary>{t('diagnostics')} · {PLUGIN_VERSION}</summary>
    <p>{t('diagnosticHint')}</p>
    <textarea aria-label={t('diagnosticText')} readOnly value={text} rows={9} />
    <button type="button" onClick={async () => {
      try { await navigator.clipboard.writeText(text); setStatus('copySucceeded'); }
      catch { setStatus('copyFailed'); }
    }}>{t('copyLogs')}</button>
    <span role="status">{status ? t(status) : ''}</span>
  </details>;
}

export class TaskStationBoundary extends React.Component {
  state = { diagnostic: null };
  static getDerivedStateFromError(error) { return { diagnostic: createDiagnostic(error, { operation: 'render' }) }; }
  render() {
    if (!this.state.diagnostic) return this.props.children;
    const { t } = this.props;
    return <section className="uts-page"><div className="uts-content"><h1>{t('title')}</h1>
      <p role="alert">{t('unexpected')}</p><DiagnosticPanel diagnostic={this.state.diagnostic} t={t} />
      <button type="button" onClick={() => this.setState({ diagnostic: null })}>{t('retry')}</button>
    </div></section>;
  }
}
