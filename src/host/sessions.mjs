import { codes, TaskStationError, checkSignal } from '../shared/errors.mjs';

/** Metadata-only adapter: headers and title projections, never query chat messages or resume agents. */
export function createSessionCatalog({ sessionQuery, sessions, sessionProjections, workspaceRegistry }) {
  const visible = header => typeof header.cwd === 'string' && header.origin !== 'side' && header.origin !== 'subagent';
  function titleOf(header) {
    const live = sessions.get(header.id);
    const block = live ? sessionProjections.getProjections(live, ['title'])
      : sessionProjections.getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true });
    if (block && 'error' in block) throw block.error;
    const value = block?.values?.title;
    const title = typeof value === 'string' ? value : value?.title;
    return typeof title === 'string' && title.trim() ? title.slice(0, 1000) : null;
  }
  async function records(signal, ids) {
    checkSignal(signal);
    const result = await sessionQuery.listSessions(signal, ids && new Set(ids));
    checkSignal(signal);
    return result.filter(record => visible(record.header));
  }
  function row(header, archived) {
    return { sessionId: header.id, title: titleOf(header), status: archived.has(header.id) ? 'archived' : 'active' };
  }
  const catalog = {
    async choices({ query = '', offset = 0 }, { signal } = {}) {
      const all = await records(signal), archived = new Set(workspaceRegistry.archivedSessionIds);
      const needle = query.trim().toLocaleLowerCase();
      const items = all.sort((a, b) => b.header.createdAt - a.header.createdAt || String(a.header.id).localeCompare(String(b.header.id)))
        .filter(record => !archived.has(record.header.id)).map(record => row(record.header, archived))
        .filter(item => !needle || (item.title || '').toLocaleLowerCase().includes(needle) || item.sessionId.toLocaleLowerCase().includes(needle));
      return { items: items.slice(offset, offset + 100), hasMore: items.length > offset + 100 };
    },
    async info(ids, { signal } = {}) {
      const all = await records(signal, ids), archived = new Set(workspaceRegistry.archivedSessionIds);
      const byId = new Map(all.map(record => [record.header.id, record.header]));
      return { items: [...new Set(ids)].map(sessionId => byId.has(sessionId) ? row(byId.get(sessionId), archived)
        : { sessionId, title: null, status: 'missing' }) };
    },
    async requireActive(sessionId, options) {
      const { items } = await catalog.info([sessionId], options);
      if (items[0].status === 'missing') throw new TaskStationError(codes.sessionMissing, 'Linked session does not exist');
      if (items[0].status === 'archived') throw new TaskStationError(codes.sessionArchived, 'Linked session is archived');
      return items[0];
    },
  };
  return catalog;
}
