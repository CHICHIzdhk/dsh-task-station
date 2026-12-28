// Use installed development dependencies, or an explicitly selected DSH runtime root.
const path = require('node:path');
const { createRequire } = require('node:module');
const root = process.env.TASK_STATION_MODULE_ROOT;
const local = createRequire(path.resolve(__dirname, '../package.json'));
let localDependencies = false;
try { local.resolve('@deepseek-ai/dsh-storage-json'); localDependencies = true; } catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
}
if (!root && !localDependencies) throw new Error('Install development dependencies first, or set TASK_STATION_MODULE_ROOT to a matching DSH runtime root.');
const load = root ? createRequire(path.join(path.resolve(root), 'package.json')) : local;
module.exports = {
  ...load('@deepseek-ai/dsh-client-connection'),
  Context: load('@deepseek-ai/cordis').Context,
  Storage: load('@deepseek-ai/dsh-storage').default,
  StorageError: load('@deepseek-ai/dsh-storage').StorageError,
  JsonStorageBackend: load('@deepseek-ai/dsh-storage-json').JsonStorageBackend,
  ...load('@deepseek-ai/dsh-storage-domain'),
  z: load('zod').z,
  defineTool: load('@deepseek-ai/dsh-tools').defineTool,
  Tools: load('@deepseek-ai/dsh-tools').default,
  ToolExecutionPipeline: load('@deepseek-ai/dsh-tools/pipeline').ToolExecutionPipeline,
  SessionData: load('@deepseek-ai/dsh-session-data-persisted').default,
  SessionProjection: load('@deepseek-ai/dsh-session-projection').default,
  SystemPrompt: load('@deepseek-ai/dsh-system-prompt').default,
  versions: Object.fromEntries(['@deepseek-ai/dsh-storage-domain', '@deepseek-ai/dsh-storage-json', '@deepseek-ai/cordis', 'zod']
    .map(name => [name, load(`${name}/package.json`).version])),
};
