import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import runtime from './runtime.cjs';
import { openTaskStation, DOMAIN_NAME } from '../src/host/service.mjs';

export const ui = { actorScope: 'ui' };
export const tool = { actorScope: 'tool', sourceSessionId: 'test-session' };

/** Real JSON backend with explicit failure injection at its durable boundary. */
export async function harness({ config, sessionCatalog, clock, root: existingRoot } = {}) {
  const parent = process.env.TASK_STATION_TEST_ROOT || fileURLToPath(new URL('../.test-data/', import.meta.url));
  await fs.mkdir(parent, { recursive: true });
  const root = existingRoot || await fs.mkdtemp(path.join(parent, 'case-'));
  const ctx = new runtime.Context();
  await ctx.plugin(runtime.Storage);
  const disk = new runtime.JsonStorageBackend(root);
  const faults = { next: null, writes: 0, beforeWrite: undefined, afterWrite: undefined };
  const backend = { close: () => disk.close(), kv: { open: async spec => {
    const unit = await disk.kv.open(spec);
    return new Proxy(unit, { get(target, key) {
      if (key === 'putRecord') return async (...args) => {
        faults.writes++;
        const mode = faults.next;
        faults.next = null;
        await faults.beforeWrite?.();
        if (mode === 'reject') throw new Error('Injected rejection before write');
        if (mode === 'unknown-before') throw new runtime.StorageError('unknown-state', 'Injected uncertain outcome');
        const value = await target.putRecord(...args);
        await faults.afterWrite?.();
        if (mode === 'unknown-after') throw new runtime.StorageError('unknown-state', 'Injected lost completion after commit');
        return value;
      };
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    }});
  }}};
  const unregister = ctx.storage.backend.register('test_json', backend);
  const facility = new runtime.DomainFacility(ctx, { backend: 'test_json' });
  const options = { storageDomain: facility, defineDomain: runtime.defineDomain, domainTable: runtime.domainTable, z: runtime.z, config, sessionCatalog, clock };
  let service;
  try { service = await openTaskStation(options); } catch (error) {
    unregister(); await disk.close(); await ctx.fiber.dispose(); throw error;
  }
  return {
    root, ctx, faults, facility, options,
    file: path.join(root, `${DOMAIN_NAME}.json`),
    get service() { return service; },
    async reopen() { await service.close(); service = await openTaskStation(options); return service; },
    async close() { try { await service.close(); } finally { unregister(); await disk.close(); await ctx.fiber.dispose(); } },
  };
}

export async function stored(h) {
  return JSON.parse(await fs.readFile(h.file, 'utf8')).tables.boards.default;
}

export function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
