// Adds the not-simple-mcp server to MCP client configs: node register-mcp.mjs <server entry> <config.json>...
// Node, not PowerShell: ConvertFrom-Json behaves differently in PowerShell 5.1 and 7.
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function register(entry, file) {
  const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  const text = (raw ?? '').replace(/^\uFEFF/, '');
  const config = text.trim() ? JSON.parse(text) : {};
  if (!isObject(config)) throw new Error('ожидался JSON-объект');
  const servers = config.mcpServers ?? {};
  if (!isObject(servers)) throw new Error('mcpServers не является объектом');

  const old = isObject(servers['not-simple-mcp']) ? servers['not-simple-mcp'] : {};
  const server = { ...old, command: 'node', args: [entry], env: { NSM_PORT: '18991', ...old.env } };
  // A BOM left by an older installer is worth a rewrite: many clients cannot parse it.
  if (raw === text && isDeepStrictEqual(old, server)) return console.log(`  = Без изменений: ${file}`);

  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (raw !== null) {
    const backup = `${file}.${new Date().toISOString().replace(/\D/g, '')}.bak`;
    fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
    console.log(`  Копия: ${backup}`);
  }
  config.mcpServers = { ...servers, 'not-simple-mcp': server };
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
  console.log(`  ✔ Обновлён: ${file}`);
}

const [entry, ...files] = process.argv.slice(2);
for (const file of files) {
  try {
    register(entry, file);
  } catch (err) {
    process.exitCode = 1;
    console.error(`  ✖ Пропущен, файл не изменён: ${file}\n    ${err.message}`);
  }
}
