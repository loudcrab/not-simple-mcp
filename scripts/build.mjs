import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'extension-src');
const out = path.join(root, 'extension');

if (!fs.existsSync(path.join(src, 'manifest.json'))) {
  throw new Error(`No extension sources in ${src}: refusing to replace ${out}`);
}

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(src, out, { recursive: true });
console.log(`Built ${path.relative(root, out)}/ from ${path.relative(root, src)}/`);
