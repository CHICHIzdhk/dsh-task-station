import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const dependencyRoot = process.env.TASK_STATION_MODULE_ROOT || root;
const { build } = createRequire(path.join(dependencyRoot, 'package.json'))('esbuild');
await fs.mkdir('dist', { recursive: true });
await fs.mkdir('.build-meta', { recursive: true });
const common = { bundle: true, nodePaths: [path.join(dependencyRoot, 'node_modules')], legalComments: 'eof', logLevel: 'warning', metafile: true };
for (const [entry, output] of [['src/host/index.mjs', 'dist/index.mjs'], ['src/host/service.mjs', 'dist/service.mjs']]) {
  const result = await build({ ...common, entryPoints: [entry], outfile: output, platform: 'node', format: 'esm', target: 'node24',
    banner: { js: "import { createRequire as taskStationRequire } from 'node:module'; const require = taskStationRequire(import.meta.url);" } });
  await fs.writeFile(path.join('.build-meta', path.basename(output) + '.json'), JSON.stringify(result.metafile));
}
const client = await build({ ...common, entryPoints: ['src/client/index.jsx'], write: false, platform: 'browser', format: 'cjs',
  target: 'es2022', external: ['react', 'react/jsx-runtime'], jsx: 'automatic', loader: { '.css': 'text' },
  define: { 'process.env.NODE_ENV': '"production"' } });
await fs.writeFile('.build-meta/client.js.json', JSON.stringify(client.metafile));
const manifest = JSON.parse(await fs.readFile('package.json', 'utf8'));
await fs.writeFile('dist/client.js', `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory:require=>{var module={exports:{}};var exports=module.exports;\n${client.outputFiles[0].text}\nreturn module.exports;}});\n`);
console.log('Built Host, service and DSH ModuleLoader Client.');
