// The list of actions in the settings: what a person can look up later.
import assert from 'node:assert/strict';
import test from 'node:test';
import { stopCalls } from '../extension-src/background/running-call.ts';
import { MCP_TOOLS } from '../protocol/json-schema.ts';
import { TOOLS, type ToolName } from '../protocol/tools/index.ts';
import { openBrowser, type Options } from './sites.ts';

const PAGE = '<title>Shop</title><button id="d">Delete account</button><input id="q" aria-label="Search">';
const open = (options: Options = {}) => {
  const env = openBrowser({ sites: (url) => (url.startsWith('http') ? PAGE : undefined), ...options });
  const lines = (tool?: string) => env.permissions.getAuditLog({ limit: 500 }).filter((e) => !tool || e.tool === tool).map(({ tool, status, decision, summary }) => ({ tool, status, decision, summary }));
  return { ...env, lines };
};

/** Arguments that pass the check of the contract; whether the call then works does not matter. */
function argsFor(name: ToolName, tabId: number): Record<string, unknown> {
  const { properties, required = [] } = MCP_TOOLS.find((t) => t.name === name)!.inputSchema as { properties: Record<string, { type?: string; enum?: string[] }>; required?: string[] };
  const value = ({ type, enum: of }: { type?: string; enum?: string[] }) => of?.[0] ?? { number: 1, boolean: true, array: ['https://a.example/'], object: {} }[type ?? ''] ?? 'x';
  if (name === 'browser_batch') return { tabId, steps: [{ tool: 'read_page' }] };
  return { ...Object.fromEntries(required.map((key) => [key, value(properties[key])])), ...('tabId' in properties ? { tabId } : {}), ...('timeoutSec' in properties ? { timeoutSec: 15 } : {}) };
}

for (const name of (Object.keys(TOOLS) as ToolName[]).filter((name) => TOOLS[name].scope !== 'hub')) {
  test(`${name}: a call leaves one line, whether it works or not`, async () => {
    const { call, openTab, permissions, lines } = open();
    await permissions.saveSettings({ allowedDomains: ['a.example'] });
    const tabId = await openTab('https://a.example/');
    await permissions.clearAuditLog();
    const ended = call(name, argsFor(name, tabId)).catch(() => {});
    // Some of them wait for the person.
    await Promise.race([ended, new Promise((r) => setTimeout(r, 300))]);
    stopCalls(new Error('stopped'));
    await ended;
    assert.equal(lines(name).length, 1, JSON.stringify(lines()));
  });
}

test('a refused call has one line, with the answer and the name of the tool that was called', async () => {
  const { call, lines } = open({ answer: () => 'deny' });
  await assert.rejects(call('tabs_create_mcp', { url: 'https://new.example/' }));
  await assert.rejects(call('semantic_tab_search', { query: 'x', scope: 'all_tabs' }));
  assert.deepEqual(lines().map(({ tool, status, decision }) => [tool, status, decision]), [['semantic_tab_search', 'denied', 'deny'], ['tabs_create_mcp', 'denied', 'deny']]);
});

test('a failed call says what it was and why it failed', async () => {
  const { call, lines } = open();
  await assert.rejects(call('workflow_recorder', { action: 'delete', workflowId: 'nope' }));
  await assert.rejects(call('read_page', { tabId: 999 }));
  const [page, flow] = lines();
  assert.deepEqual([flow.status, page.status], ['error', 'error']);
  assert.match(flow.summary, /^workflow_recorder\.delete: Workflow 'nope' not found/);
  assert.match(page.summary, /^read_page: .*999/);
});

test('a click is there with the name of what was pressed, a visit with the site it went to', async () => {
  const { call, openTab, pageOf, permissions, lines } = open();
  const tabId = await openTab('https://a.example/');
  const { document } = pageOf(tabId);
  document.elementFromPoint = () => document.getElementById('d');
  await call('computer', { tabId, action: 'left_click', coordinate: [5, 5] });
  assert.equal(lines('computer')[0].summary, 'computer.left_click "Delete account"');
  await call('navigate', { tabId, url: 'https://b.example/' });
  assert.equal(permissions.getAuditLog({ limit: 1 })[0].domain, 'b.example');
});

test('what is typed into a secret field is not there', async () => {
  const { call, openTab, permissions } = open({ sites: () => '<label>Password <input id="p" type="password"></label>' });
  const tabId = await openTab('https://a.example/');
  await call('form_input', { tabId, selector: '#p', value: 'hunter2' });
  await call('form_input', { tabId, selector: '#gone', value: 'hunter2' }).catch(() => {});
  const log = JSON.stringify(permissions.getAuditLog());
  assert.match(log, /form_input/);
  assert.doesNotMatch(log, /hunter2/);
});
