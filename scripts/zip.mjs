import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOS_DATE_1980_01_01 = 0x21;

const filesUnder = (dir) =>
  fs
    .readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => path.relative(root, path.join(d.parentPath, d.name)).split(path.sep).join('/'))
    .sort();

const writeZip = (zipName, entries) => {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, rel] of entries) {
    const data = fs.readFileSync(path.join(root, rel));
    const packed = zlib.deflateRawSync(data);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(DOS_DATE_1980_01_01, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);

    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt16LE(DOS_DATE_1980_01_01, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(packed.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(nameBuf.length, 28);
    dir.writeUInt32LE(offset, 42);

    parts.push(local, nameBuf, packed);
    central.push(dir, nameBuf);
    offset += local.length + nameBuf.length + packed.length;
  }
  if (entries.length > 0xffff || offset > 0xffffffff) throw new Error(`${zipName} needs ZIP64`);

  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  fs.writeFileSync(path.join(root, zipName), Buffer.concat([...parts, centralBuf, end]));
  console.log(`${zipName}: ${entries.length} files`);
};

const extension = filesUnder('extension');
writeZip(
  'not-simple-mcp-cws-extension.zip',
  extension.map((rel) => [rel.slice('extension/'.length), rel])
);

const BUNDLE_FILES = [
  'AGENT_PROMPT.md',
  'CHROME_WEB_STORE.md',
  'INSTALL.md',
  'LICENSE',
  'PRIVACY.md',
  'README.md',
  'install.cmd',
  'install.ps1',
  'mcp-server/LICENSE',
  'mcp-server/README.md',
  'mcp-server/package.json',
  'mcp-server/package-lock.json',
].filter((rel) => fs.existsSync(path.join(root, rel)));

const bundle = [
  ...new Set([
    ...BUNDLE_FILES,
    ...extension,
    ...filesUnder('mcp-server/dist'),
    ...filesUnder('skill'),
  ]),
].sort();
writeZip(
  'not-simple-mcp-bundle.zip',
  bundle.map((rel) => [rel, rel])
);
