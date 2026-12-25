import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openBrowser } from './sites.ts';

const SHOP = 'https://shop.example/';
const DECLARED = '<script type="application/mcp+json">{"tools":[{"name":"add_to_cart","description":"Adds"}]}</script>';

interface Listed {
  toolCount: number;
  tools: { name: string; source: string; callable?: boolean }[];
}

async function shop(setup: string) {
  const env = openBrowser({ sites: () => DECLARED });
  const tabId = await env.openTab(SHOP);
  env.pageOf(tabId).window.eval(setup);
  const use = <T = { result: unknown }>(args: object) => env.call<T>('execute_page_tool', { tabId, ...args });
  return { use, window: env.pageOf(tabId).window as unknown as Record<string, unknown> & { eval(code: string): unknown } };
}

test('a tool that a page only declares is named as such, not as missing', async () => {
  const { use } = await shop('window.__mcpTools = { version: 2, ping: () => "pong" }');
  const { tools } = await use<Listed>({ action: 'list' });
  assert.deepEqual(tools.map(({ name, callable }) => [name, callable]), [['ping', undefined], ['add_to_cart', false]]);
  await assert.rejects(use({ toolName: 'add_to_cart' }), /add_to_cart.*declare/s);
  await assert.rejects(use({ toolName: 'nothing' }), /'nothing' not found.*ping, add_to_cart/);
  assert.equal((await use({ toolName: 'ping' })).result, 'pong');
});

test('a declared tool runs through the callTool of the page', async () => {
  const { use } = await shop('navigator.modelContext = { tools: [], callTool: async (name, args) => name + ":" + args.id }');
  assert.equal((await use<Listed>({ action: 'list' })).tools[0].callable, undefined);
  assert.equal((await use({ toolName: 'add_to_cart', arguments: { id: 7 } })).result, 'add_to_cart:7');
});

test('a list that a page tool gives is cut with a word about it', async () => {
  const { use } = await shop('window.__mcpTools = { rows: () => Array.from({ length: 1500 }, (_, i) => i) }');
  const rows = (await use({ toolName: 'rows' })).result as unknown[];
  assert.deepEqual([rows.length, rows.at(-1)], [1001, '... [500 more items, truncated]']);
});

test('the error text of a page tool reaches the agent', async () => {
  const { use } = await shop(`window.__mcpTools = {
    pay: async () => { throw new Error('Card was declined'); },
    plain: () => { throw 'no stock'; },
  }`);
  await assert.rejects(use({ toolName: 'pay' }), /pay.*Card was declined/);
  await assert.rejects(use({ toolName: 'plain' }), /plain.*no stock/);
});

test('an endless or broken tool list of a page does not hang the call or hide its other tools', async () => {
  const { use, window } = await shop(`
    window.pulled = 0;
    navigator.modelContext = { getTools: function* () { while (window.pulled < 50000) yield { name: 'tool' + ++window.pulled }; } };
    const circle = { type: 'object' };
    circle.self = circle;
    window.__mcpTools = [
      { get name() { throw new Error('no'); } },
      { name: { not: 'text' }, execute() {} },
      { name: 'count', description: 'x'.repeat(100000), inputSchema: circle, execute: () => 7 },
    ];`);
  const { toolCount, tools } = await use<Listed>({ action: 'list' });
  assert.ok(Number(window.pulled) <= 1000 && toolCount <= 500, `${window.pulled} tools were read`);
  const count = tools.find(({ name }) => name === 'count') as { description?: string; inputSchema?: unknown } | undefined;
  assert.ok(count && String(count.description).length <= 2000);
  assert.deepEqual(count.inputSchema, { type: 'object' });
  assert.equal((await use({ toolName: 'count' })).result, 7);

  window.eval('navigator.modelContext = { getTools() { throw new Error("no"); } }');
  assert.deepEqual((await use<Listed>({ action: 'list' })).tools.map(({ name }) => name), ['count', 'add_to_cart']);
});
