import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openBrowser } from './browser.ts';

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
  return { use };
}

test('a tool that a page only declares is named as such, not as missing', async () => {
  const { use } = await shop('window.__mcpTools = { ping: () => "pong" }');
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

test('the error text of a page tool reaches the agent', async () => {
  const { use } = await shop(`window.__mcpTools = {
    pay: async () => { throw new Error('Card was declined'); },
    plain: () => { throw 'no stock'; },
  }`);
  await assert.rejects(use({ toolName: 'pay' }), /pay.*Card was declined/);
  await assert.rejects(use({ toolName: 'plain' }), /plain.*no stock/);
});
