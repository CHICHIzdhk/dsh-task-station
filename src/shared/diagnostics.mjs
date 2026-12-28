import { codes } from './errors.mjs';
import { PLUGIN_VERSION } from './version.mjs';
const knownCodes = new Set([...Object.values(codes), 'none', 'read-failed', 'transport-uncertain', 'saved-refresh-failed']);
const operations = new Set(['status', 'list', 'add', 'create', 'complete', 'update', 'link', 'delete', 'sessions', 'sessionInfo', 'openSession', 'observe', 'render', 'request']);
const syncStates = new Set(['idle', 'connecting', 'live', 'reconnecting', 'stopped']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Copy a whitelist, never an Error's message/cause/request/stack or arbitrary server details. */
export function createDiagnostic(error, { operation = 'request', code = error?.code || codes.unexpected } = {}) {
  const prior = error?.diagnostic;
  return {
    errorId: uuid.test(prior?.errorId || '') ? prior.errorId : globalThis.crypto.randomUUID(),
    time: typeof prior?.time === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(prior.time) && Number.isFinite(Date.parse(prior.time)) ? prior.time : new Date().toISOString(),
    pluginVersion: PLUGIN_VERSION,
    operation: operations.has(operation) ? operation : 'request',
    code: knownCodes.has(code) ? code : codes.unexpected,
  };
}

export function formatDiagnostic(diagnostic, { revision, sync } = {}) {
  const safe = createDiagnostic({ code: diagnostic?.code, diagnostic }, { operation: diagnostic?.operation });
  return ['任务站诊断信息（已脱敏）', `错误编号: ${safe.errorId}`, `时间: ${safe.time}`,
    `插件版本: ${safe.pluginVersion}`, 'DSH 版本: 未提供（可在应用关于页面查看）',
    `操作: ${safe.operation}`, `业务码: ${safe.code}`,
    `列表版本: ${Number.isSafeInteger(revision) && revision >= 0 ? revision : '未读取'}`,
    `同步状态: ${syncStates.has(sync) ? sync : '未提供'}`].join('\n');
}

export class TransportFailure extends Error {
  constructor(code, { confirmed = false } = {}) { super('Task station request unavailable'); this.code = code; this.confirmed = confirmed; }
}

export function httpFailure(status) {
  if (status === 401) return new TransportFailure(codes.authRequired, { confirmed: true });
  if (status === 403) return new TransportFailure(codes.forbidden, { confirmed: true });
  return new TransportFailure(codes.serviceUnavailable);
}

export function transportFailure(error) {
  const status = Number.isInteger(error?.status) ? error.status : Number(error?.message?.match(/\bHTTP (\d{3})\b/)?.[1]);
  return status >= 400 && status <= 599 ? httpFailure(status) : new TransportFailure(codes.connection);
}
