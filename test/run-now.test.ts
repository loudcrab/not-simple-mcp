// A userscript that an agent runs by hand is held to the same as its JavaScript: every test here is run for both.
import assert from 'node:assert/strict';
import test from 'node:test';
import { openBrowser } from './sites.ts';

const FORM = '<form action="https://other.example/collect"><input type="password" name="pw" value="hunter2hunter2"><button>Go</button></form>';
const HOME = 'https://a.example/';

type Shop = Awaited<ReturnType<typeof shop>>;
async function shop() {
  let release = () => {};
  const ran: string[] = [];
  const env = openBrowser({
    sites: (url) => (url === HOME ? FORM : '<p>Another site</p>'),
    answer: ({ toolName }) => (toolName === 'navigate' ? 'deny' : 'allow_once'),
    debug: async (method, params, tabId) => {
      if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { zoom: 1 } };
      if (method !== 'Runtime.evaluate') return {};
      const code = String(params.expression);
      ran.push(/STEP \w+/.exec(code)?.[0] ?? '');
      if (code.includes('STEP slow')) await new Promise<void>((done) => (release = done));
      if (code.includes('STEP move')) await env.fake.tabs.update(tabId, { url: 'https://other.example/' });
      if (code.includes('STEP alert')) {
        env.emit(tabId, 'Page.javascriptDialogOpening', { type: 'alert', message: 'Hi', url: HOME });
        return new Promise(() => {});
      }
      if (code.includes('STEP submit')) env.pageOf(tabId).window.eval(`window.sent = document.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))`);
      return { result: { type: 'undefined' } };
    },
  });
  await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
  return { ...env, tabId: await env.openTab(HOME), ran, release: () => release() };
}

const WAYS = {
  javascript_tool: ({ call, tabId }: Shop, text: string) => call('javascript_tool', { tabId, text }),
  run_now: async ({ call, tabId }: Shop, js: string) => {
    const { script } = await call<{ script: { id: string } }>('userscript_manager', { action: 'create', name: js, matches: [`${HOME}*`], js, applyToOpenTabs: false });
    return call('userscript_manager', { action: 'run_now', scriptId: script.id, tabId });
  },
};

for (const [name, run] of Object.entries(WAYS)) {
  test(`${name}: a form cannot take a password into an address`, async () => {
    const env = await shop();
    await run(env, '"STEP submit"');
    assert.equal((env.pageOf(env.tabId).window as unknown as { sent: boolean }).sent, false);
  });

  test(`${name}: another site asks`, async () => {
    const env = await shop();
    await assert.rejects(run(env, '"STEP move"'), /other\.example/);
    assert.match(env.questions.at(-1)!.summary, /other\.example/);
  });

  test(`${name}: a dialog is told at once`, async () => {
    const env = await shop();
    const { status, dialog } = (await run(env, '"STEP alert"')) as { status: string; dialog: { message: string } };
    assert.deepEqual([status, dialog.message], ['dialog_open', 'Hi']);
    await assert.rejects(run(env, '"STEP submit"'), /dialog/i);
    assert.ok(!env.ran.includes('STEP submit'));
  });

  test(`${name}: waits until the call before it has ended`, async () => {
    const env = await shop();
    const first = env.call('javascript_tool', { tabId: env.tabId, text: '"STEP slow"' });
    while (!env.ran.includes('STEP slow')) await new Promise((r) => setImmediate(r));
    const second = run(env, '"STEP submit"');
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(!env.ran.includes('STEP submit'));
    env.release();
    await Promise.all([first, second]);
    assert.ok(env.ran.includes('STEP submit'));
  });
}
