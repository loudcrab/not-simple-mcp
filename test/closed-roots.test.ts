// A closed shadow root is read and pressed only in a component the page has defined: a panel of another extension stays closed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { openBrowser } from './sites.ts';

const PAGE = `<title>Shop</title><shop-cart id="mine"></shop-cart><div id="plain"></div><com-vault-button id="vault"></com-vault-button><div id="open"></div>
  <form id="form"><input name="localName" aria-label="Voucher"></form>`;

async function shop() {
  const env = openBrowser({ sites: () => PAGE, answer: () => 'allow_once' });
  await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
  const tabId = await env.openTab('https://a.example/');
  const pressed = env.pageOf(tabId).runIn('MAIN', () => {
    const log: string[] = [];
    customElements.define('shop-cart', class extends HTMLElement {});
    for (const [id, mode, name] of [['mine', 'closed', 'Check out'], ['plain', 'closed', 'Autofill'], ['vault', 'closed', 'Vault'], ['open', 'open', 'Gift wrap']] as const) {
      const root = document.getElementById(id)!.attachShadow({ mode });
      root.innerHTML = `<button>${name}</button><input aria-label="${name} field">`;
      root.querySelector('button')!.addEventListener('click', () => log.push(name));
    }
    return log;
  });
  return { ...env, tabId, pressed };
}

test('a component of the page is read and pressed, a closed root of anything else is not', async () => {
  const { call, tabId, pressed } = await shop();
  const { pageContent } = await call<{ pageContent: string }>('read_page', { tabId });
  assert.deepEqual(['Check out', 'Gift wrap', 'Voucher', 'Autofill', 'Vault'].map((name) => pageContent.includes(name)), [true, true, true, false, false]);
  for (const query of ['autofill', 'vault']) {
    assert.doesNotMatch(JSON.stringify(await call('find', { tabId, query })), /Autofill|Vault/, query);
    await assert.rejects(call('smart_act', { tabId, instruction: `click ${query}` }));
  }
  await call('smart_act', { tabId, instruction: 'click check out' });
  assert.ok(!pressed.includes('Autofill') && !pressed.includes('Vault'));
});
