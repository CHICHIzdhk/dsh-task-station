/** Collect licenses for packages actually included by esbuild. Run after build. */
import fs from 'node:fs/promises';
import path from 'node:path';
const root = process.cwd();
const packages = new Map();
for (const file of ['index.mjs.json', 'service.mjs.json', 'client.js.json']) {
  const meta = JSON.parse(await fs.readFile(path.join('.build-meta', file), 'utf8'));
  for (const input of Object.keys(meta.inputs)) {
    if (!input.includes('node_modules/')) continue;
    let dir = path.dirname(path.resolve(input));
    while (dir !== path.dirname(dir)) {
      try {
        const data = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
        if (data.name && data.version) {
          packages.set(`${data.name}@${data.version}`, { dir, data });
          break;
        }
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      dir = path.dirname(dir);
    }
  }
}
const sections = ['# Third-party notices\n\nThis file covers packages included in the generated JavaScript bundles. The project MIT license does not replace these licenses. React is supplied externally by the DSH host. Development-only tools and dependencies retain their own licenses.\n'];
const inventory = [];
for (const [key, {dir, data}] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
  const names = (await fs.readdir(dir)).filter(name => /^(licen[cs]e|copying|notice)(\.|$)/i.test(name));
  if (!names.length) throw new Error(`Missing license text: ${key}`);
  const texts = [];
  for (const name of names.sort()) {
    const stat = await fs.stat(path.join(dir, name));
    if (stat.isFile()) texts.push(`### ${name}\n\n\`\`\`text\n${(await fs.readFile(path.join(dir, name), 'utf8')).trim()}\n\`\`\``);
  }
  if (!texts.length) throw new Error(`No license files: ${key}`);
  if (!['MIT', 'Apache-2.0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD'].includes(data.license)) throw new Error(`Review license manually: ${key} (${data.license})`);
  inventory.push({name:data.name, version:data.version, license:data.license, files:names});
  sections.push(`## ${key}\n\nLicense: ${data.license}\n\n${texts.join('\n\n')}\n`);
}
await fs.writeFile('THIRD_PARTY_NOTICES.md', sections.join('\n'));
await fs.writeFile('.build-meta/licenses.json', JSON.stringify(inventory, null, 2) + '\n');
console.log(`Included ${inventory.length} bundled-package license notices.`);
