// Looks at what is shipped, not at the sources. `npm run check` builds and packs it first.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.join(import.meta.dirname, '..');
const extension = path.join(root, 'extension');
const files = fs.readdirSync(extension, { recursive: true, withFileTypes: true })
  .filter((d) => d.isFile())
  .map((d) => path.relative(extension, path.join(d.parentPath, d.name)).split(path.sep).join('/'));
const read = (file: string) => fs.readFileSync(path.join(extension, file), 'utf8');

test('every file that the manifest, a page or a script of the extension names is there', () => {
  const missing: string[] = [];
  for (const file of files.filter((f) => /\.(js|html|json)$/.test(f) && !f.startsWith('gif'))) {
    const named = file.endsWith('.html')
      ? [...read(file).matchAll(/(?:src|href)="([^":#]+)"/g)].map((m) => path.posix.join(path.posix.dirname(file), m[1]))
      : [...read(file).matchAll(/"\/?([\w/-]+\.(?:js|html|css|png))(?:\?[^"]*)?"/g)].map((m) => m[1]);
    // 'app.js' is an example in the text of a tool.
    for (const name of named) if (name !== 'app.js' && !files.includes(name)) missing.push(`${file}: ${name}`);
  }
  assert.deepEqual(missing, []);
});

test('no function that is sent into a page needs a helper of the bundler', () => {
  const helper = /\b__(?:name|async|spreadValues|spreadProps|objRest|publicField|privateGet)\(/;
  assert.deepEqual(files.filter((f) => f.startsWith('background/') && helper.test(read(f))), []);
});

/** The names in the central directory of a zip. */
function namesIn(zip: string) {
  const data = fs.readFileSync(path.join(root, zip));
  const names: string[] = [];
  for (let at = data.indexOf('PK\x01\x02'); at >= 0; at = data.indexOf('PK\x01\x02', at + 46)) names.push(data.toString('utf8', at + 46, at + 46 + data.readUInt16LE(at + 28)));
  return names;
}

test('the archive for the store is the extension and nothing else', () => {
  assert.deepEqual(namesIn('not-simple-mcp-cws-extension.zip').sort(), files.toSorted());
});

test('the licences of the code of others go along, and no script names a map that is not there', () => {
  const licences = read('THIRD-PARTY-LICENSES.txt');
  for (const owner of ['Johan Nordberg', 'Anthony Dekker', 'Colin McDonnell']) assert.ok(licences.includes(owner), owner);
  assert.deepEqual(files.filter((f) => f.endsWith('.js') && read(f).includes('sourceMappingURL=')), []);
});

test('the bundle has the built program and the built extension, and no sources, tests or dev files', () => {
  const names = namesIn('not-simple-mcp-bundle.zip');
  for (const file of [
    'extension/manifest.json',
    'mcp-server/dist/index.js',
    'mcp-server/package.json',
    'install.cmd',
    'install.ps1',
    'skill/not-simple-mcp/SKILL.md',
    'skill/not-simple-mcp/scripts/nsm-cli.mjs',
  ]) {
    assert.ok(names.includes(file), file);
  }
  const forbiddenPrefixes = [
    'extension-src/',
    'live-test/',
    'test/',
    'protocol/',
    'scripts/',
    'mcp-server/src/',
    'mcp-server/test/',
    '.github/',
  ];
  const forbiddenFiles = new Set([
    '.gitignore',
    'package.json',
    'package-lock.json',
    'tsconfig.base.json',
    'mcp-server/tsconfig.json',
  ]);
  assert.deepEqual(
    names.filter((n) => forbiddenFiles.has(n) || forbiddenPrefixes.some((p) => n.startsWith(p))),
    []
  );
  assert.deepEqual(namesIn('not-simple-mcp-cws-extension.zip').filter((n) => n.startsWith('live-test/')), []);
});
