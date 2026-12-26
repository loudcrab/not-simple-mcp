import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'extension-src');
const out = path.join(root, 'extension');
const hub = path.join(root, 'mcp-server');
const VENDORED = new Set(['gif.js', 'gif.worker.js']);

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const { VERSION } = await import('../protocol/version.ts');
for (const rel of ['package.json', 'mcp-server/package.json']) {
  const { version } = readJson(path.join(root, rel));
  if (version !== VERSION) throw new Error(`${rel} says ${version}, protocol/version.ts says ${VERSION}`);
}

// keepNames must stay off and the target modern: functions passed to executeScript are
// serialised with toString(), so a bundler helper they reference does not exist on the page.
const common = {
  bundle: true,
  logLevel: 'warning',
  charset: 'utf8',
};

fs.rmSync(path.join(hub, 'dist'), { recursive: true, force: true });
const zodNotice = { js: '/*! Includes zod, MIT License, Copyright (c) Colin McDonnell */' };

await esbuild.build({
  ...common,
  banner: zodNotice,
  entryPoints: [path.join(hub, 'src/index.ts'), path.join(hub, 'src/sandbox-worker.ts')],
  outdir: path.join(hub, 'dist'),
  format: 'esm',
  platform: 'node',
  target: 'node18',
  external: ['ws', 'quickjs-emscripten-core', '@jitl/quickjs-wasmfile-release-sync'],
});
// `setup` installs the skill from here when the program came from npm.
fs.cpSync(path.join(root, 'skill/not-simple-mcp'), path.join(hub, 'dist/skill'), { recursive: true });
console.log('Built mcp-server/dist/');

if (!fs.existsSync(path.join(src, 'manifest.json'))) {
  throw new Error(`No extension sources in ${src}: refusing to replace ${out}`);
}
fs.rmSync(out, { recursive: true, force: true });

const files = fs
  .readdirSync(src, { recursive: true, withFileTypes: true })
  .filter((d) => d.isFile())
  .map((d) => path.relative(src, path.join(d.parentPath, d.name)).split(path.sep).join('/'));
const isScript = (rel) => /\.[jt]s$/.test(rel) && !VENDORED.has(rel);
const source = (name) => files.find((rel) => rel.replace(/\.[jt]s$/, '') === name) ?? `${name}.ts`;

for (const rel of files) {
  if (isScript(rel) || rel === 'tsconfig.json' || rel === 'manifest.json') continue;
  fs.mkdirSync(path.dirname(path.join(out, rel)), { recursive: true });
  fs.copyFileSync(path.join(src, rel), path.join(out, rel));
}
fs.writeFileSync(
  path.join(out, 'manifest.json'),
  JSON.stringify({ ...readJson(path.join(src, 'manifest.json')), version: VERSION }, null, 2) + '\n'
);

const extension = { ...common, absWorkingDir: src, outdir: out, outbase: src, target: 'chrome120' };
await esbuild.build({
  ...extension,
  entryPoints: ['background/service-worker', 'background/userscript-manager'].map(source),
  banner: zodNotice,
  chunkNames: 'background/chunk-[hash]',
  format: 'esm',
  splitting: true,
});
await esbuild.build({
  ...extension,
  entryPoints: [
    'content/accessibility-tree',
    'content/form-send-guard',
    'content/cover-secrets',
    'content/cursor-motion',
    'content/agent-visual-indicator',
    'shared/i18n',
    'shared/ui-parts',
    'approval',
    'devtools',
    'gif_viewer',
    'offscreen',
    'options',
    'popup',
    'protected-input',
    'sidepanel',
    'welcome',
  ].map(source),
  format: 'iife',
});
console.log('Built extension/ from extension-src/');
