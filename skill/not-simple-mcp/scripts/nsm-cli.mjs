#!/usr/bin/env node
// Runs the Not Simple MCP program this skill was installed with: node nsm-cli.mjs status | doctor | call <tool> [json args]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
let installed;
try {
  installed = JSON.parse(fs.readFileSync(path.join(here, 'nsm-config.json'), 'utf8')).mcpServerEntry;
} catch {}
const entry = [process.env.NSM_MCP_ENTRY, installed, path.resolve(here, '../../../mcp-server/dist/index.js')].find((file) => file && fs.existsSync(file));
if (!entry) {
  console.error(`Not Simple MCP is not at ${installed ?? 'the place it was installed to'} any more. Run: npx -y not-simple-mcp setup`);
  process.exit(1);
}
if (process.env.NSM_HUB_URL) process.env.NSM_PORT ??= new URL(process.env.NSM_HUB_URL).port;
if (process.argv.length < 3) process.argv.push('status');
await import(pathToFileURL(entry));
