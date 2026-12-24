// A tab may stand on a site nobody has answered for: it is asked about before anything is done or read there.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApprovalDecision } from '../extension-src/shared/messages.ts';
import { TabGroupManager } from '../extension-src/background/tab-group-manager.ts';
import { openBrowser, type Site } from './sites.ts';

const A = 'https://a.example/';
const NEW = 'https://new.example/';
/** The server sends the visitor on. */
const TO_NEW = `${A}to-new`;
const TEXT = 'text of the new site';
const page = (url: string) =>
  url.startsWith(NEW) ? `<title>new</title><main><p>${TEXT}</p><button>Go on</button></main>`
  : url.includes('bing.com') ? '<title>x</title><ol><li class="b_algo"><h2><a href="https://found.example/">A result</a></h2><p>about x</p></li></ol>'
  : '<title>a</title><main><p>text of a</p></main>';
/** Where the servers send the visitor. */
const landing = (url: string) =>
  url.startsWith(TO_NEW) || url.startsWith('https://www.google.com/') ? NEW : url.replace('https://www.bing.com/', 'https://cn.bing.com/');

async function browser(decision: ApprovalDecision = 'deny', settings: object = {}) {
  /** `first` goes before the answer that is always the same. */
  const person = { answers: decision, first: [] as ApprovalDecision[] };
  const env = openBrowser({
    answer: () => person.first.shift() ?? person.answers,
    sites: (url): Site | undefined => (url.startsWith('http') ? { html: page(landing(url)), url: landing(url) } : undefined),
    debug: (method, params, tabId) => {
      if (method === 'Page.navigate') {
        void env.fake.tabs.update(tabId, { url: String(params.url) });
        queueMicrotask(() => env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: env.tabs.get(tabId)?.url } }));
      }
      return method === 'Page.getLayoutMetrics' ? { cssVisualViewport: { zoom: 1 } } : {};
    },
  });
  await env.permissions.saveSettings({ allowedDomains: ['a.example'], ...settings });
  const tabId = await env.openTab(A);
  env.questions.length = 0;
  const outcome = (tool: string, args: object = {}) => env.call(tool, { tabId, ...args }).then((out) => JSON.stringify(out), (err: Error) => err.message);
  const click = () => outcome('computer', { action: 'left_click', coordinate: [1, 1] });
  return { ...env, tabId, person, outcome, click };
}

for (const tool of ['read_page', 'get_page_text', 'extract_markdown']) {
  test(`${tool}: a site the person has just refused is asked about again, and not read`, async () => {
    const { outcome, questions } = await browser();
    assert.match(await outcome('navigate', { url: TO_NEW }), /DomainTransitionPausedError/);
    for (const asked of [2, 3]) {
      const out = await outcome(tool);
      assert.ok(!out.includes(TEXT), out);
      assert.equal(questions.length, asked);
      assert.match(questions[asked - 1].summary, /a\.example → new\.example/);
    }
  });
}

test('the agent can leave a refused site without a question', async () => {
  const { outcome, questions } = await browser();
  await outcome('navigate', { url: TO_NEW });
  assert.match(await outcome('navigate', { url: A }), /navigated/);
  assert.match(await outcome('get_page_text'), /text of a/);
  assert.equal(questions.length, 1);
});

test('a step in the history to another page of the refused site does not open it', async () => {
  const { outcome, tabId, fake } = await browser();
  await outcome('navigate', { url: TO_NEW });
  Object.assign(fake.tabs, { goBack: () => fake.tabs.update(tabId, { url: `${NEW}earlier` }) });
  Object.assign(fake.debugger, { attach: async () => { throw new Error('Another debugger is attached.'); } });
  await outcome('navigate', { url: 'back' });
  assert.ok(!(await outcome('get_page_text')).includes(TEXT));
});

test('tabs_create_mcp: the page a refused redirect has opened is not read', async () => {
  const { call, tabs } = await browser();
  await assert.rejects(call('tabs_create_mcp', { url: TO_NEW }), /DomainTransitionPausedError/);
  const tabId = [...tabs.values()].find((tab) => tab.url === NEW)?.id as number;
  await assert.rejects(call('get_page_text', { tabId }), /DomainTransitionPausedError/);
});

test('a page that comes after the click has ended is asked about before it is read', async () => {
  const { click, outcome, tabId, questions, fake, person } = await browser();
  await click();
  await fake.tabs.update(tabId, { url: NEW });
  assert.ok(!(await outcome('get_page_text')).includes(TEXT));
  person.answers = 'allow_once';
  assert.match(await outcome('get_page_text'), new RegExp(TEXT));
  assert.match(await outcome('get_page_text'), new RegExp(TEXT));
  assert.equal(questions.length, 2, 'one refusal and one answer that holds while the tab stays there');
});

test('one answer is enough for a call on a page that has come meanwhile', async () => {
  const { click, tabId, questions, fake } = await browser('allow_once');
  await fake.tabs.update(tabId, { url: NEW });
  await click();
  assert.deepEqual(questions.map((q) => q.summary), ['Domain transition: a.example → new.example']);
});

test('a tab that a page has opened comes with the answers of that page', async () => {
  const { call, tabId, questions, fake, tabs, fire, tabGroups } = await browser();
  tabGroups.registerListeners();
  const open = async (url: string, event: string) => {
    const { id } = await fake.tabs.create({ url, groupId: tabs.get(tabId)?.groupId } as never);
    if (event === 'tabs.onCreated') await fire(event, { ...tabs.get(id as number), openerTabId: tabId });
    else await fire(event, { sourceTabId: tabId, tabId: id });
    return id;
  };
  for (const event of ['tabs.onCreated', 'webNavigation.onCreatedNavigationTarget']) {
    questions.length = 0;
    await assert.rejects(call('get_page_text', { tabId: await open(NEW, event) }), /DomainTransitionPausedError/);
    assert.equal(questions.length, 1, event);
    assert.match(questions[0].summary, /a\.example → new\.example/);
    await call('get_page_text', { tabId: await open(`${A}other`, event) });
    assert.equal(questions.length, 1, event);
  }
});

test('a tab the person gives comes with its page, and is asked about when it goes on', async () => {
  const { call, questions, fake, tabs } = await browser('allow_once');
  const { id: tabId } = await fake.tabs.create({ url: NEW });
  await call('tabs_manage_mcp', { action: 'adopt_tab', tabId });
  assert.match(JSON.stringify(await call('get_page_text', { tabId })), new RegExp(TEXT));
  assert.equal(questions.length, 1);
  await fake.tabs.update(tabId as number, { url: 'https://other.example/' });
  await call('get_page_text', { tabId });
  assert.equal(questions.length, 2);

  // To name a tab of its own is no way around the question.
  await fake.tabs.update(tabId as number, { url: NEW });
  assert.equal(tabs.get(tabId as number)?.url, NEW);
  await call('tabs_manage_mcp', { action: 'adopt_tab', tabId });
  await call('get_page_text', { tabId });
  assert.equal(questions.length, 3);
});

test('no picture shows a refused site: neither a frame of a recording nor the last look of a batch', async () => {
  const env = await browser();
  const { sendCommand } = env.fake.debugger as unknown as { sendCommand: (target: { tabId: number }, method: string, params?: object) => Promise<unknown> };
  const pictured: (string | undefined)[] = [];
  Object.assign(env.fake.debugger, {
    sendCommand: async (target: { tabId: number }, method: string, params?: object) => {
      if (method !== 'Page.captureScreenshot') return sendCommand(target, method, params);
      pictured.push(env.tabs.get(target.tabId)?.url);
      return { data: 'UE5H' };
    },
  });
  await env.outcome('gif_creator', { action: 'start_recording' });
  assert.deepEqual(pictured, [A]);
  await env.outcome('navigate', { url: TO_NEW });
  assert.match(await env.outcome('browser_batch', { steps: [{ tool: 'navigate', arguments: { url: TO_NEW } }] }), /No picture was taken: The user has not allowed 'new\.example' yet/);
  assert.ok(!pictured.includes(NEW), String(pictured));
  assert.equal(env.questions.length, 2, 'the batch asks once, for its step');
});

test('a search over the tabs of the session leaves out what the person has not allowed', async () => {
  const { call, outcome, tabId } = await browser();
  await outcome('navigate', { url: TO_NEW });
  const out = await call<{ matchCount: number; notAllowed: { tabIds: number[] } }>('semantic_tab_search', { query: 'text' });
  assert.deepEqual([out.matchCount, out.notAllowed.tabIds], [0, [tabId]]);
  await outcome('navigate', { url: A });
  assert.equal((await call<{ matchCount: number }>('semantic_tab_search', { query: 'text' })).matchCount, 1);
});

test('"Allow once" for a redirect is one visit, as for an address the agent opens', async () => {
  const counts = [];
  for (const url of [TO_NEW, NEW]) {
    const { outcome, click, questions } = await browser('allow_once');
    await outcome('navigate', { url });
    await outcome('get_page_text');
    await click();
    await outcome('navigate', { url: A });
    await outcome('navigate', { url: NEW });
    counts.push(questions.map((q) => q.toolName));
  }
  assert.deepEqual(counts[0], ['navigate', 'computer', 'navigate']);
  assert.deepEqual(counts[1], counts[0]);
});

test('an answer for an hour ends also for a tab that has stayed there', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { outcome, questions, person } = await browser('allow_hour');
  await outcome('navigate', { url: TO_NEW });
  person.answers = 'deny';
  assert.match(await outcome('get_page_text'), new RegExp(TEXT));
  assert.equal(questions.length, 1);
  t.mock.timers.tick(61 * 60_000);
  assert.ok(!(await outcome('get_page_text')).includes(TEXT));
});

test('a site that was only visited in Autopilot is asked about once it is off', async () => {
  const { outcome, questions, permissions } = await browser('deny', { preset: 'autopilot' });
  await outcome('navigate', { url: NEW });
  assert.match(await outcome('get_page_text'), new RegExp(TEXT));
  assert.equal(questions.length, 0);
  await permissions.setPreset('smart_guard');
  assert.ok(!(await outcome('get_page_text')).includes(TEXT));
  await outcome('navigate', { url: A });
  await outcome('navigate', { url: NEW });
  assert.equal(questions.length, 2);
});

test('with the question about other sites switched off, a tab may go where it wants', async () => {
  const { outcome, questions } = await browser('deny', { confirmDomainTransition: false });
  await outcome('navigate', { url: TO_NEW });
  assert.match(await outcome('get_page_text'), new RegExp(TEXT));
  assert.equal(questions.length, 0);
});

test('the answers of a tab survive a restart of the service worker', async () => {
  const { outcome, tabId, tabGroups } = await browser('allow_once');
  await outcome('navigate', { url: TO_NEW });
  await tabGroups.persistToStorage();
  const after = new TabGroupManager();
  await after.init();
  assert.deepEqual(after.sessions.get('s')?.answeredSites?.[tabId], ['new.example']);
});

/** The agent has its plan answered, visits the new site and comes back to it later. */
async function planned(decision: ApprovalDecision) {
  const env = await browser(decision);
  await env.call('update_plan', { domains: ['new.example'], approach: 'read' });
  env.person.answers = 'deny';
  assert.match(await env.outcome('navigate', { url: NEW }), /navigated/);
  assert.equal(env.questions.length, 1);
  const comeBack = async () => {
    await env.outcome('navigate', { url: A });
    return /navigated/.test(await env.outcome('navigate', { url: `${NEW}later` }));
  };
  return { ...env, comeBack };
}

test('"Allow once" for a plan is one visit, which lasts until the tab leaves the site', async () => {
  const { comeBack, outcome } = await planned('allow_once');
  assert.match(await outcome('get_page_text'), new RegExp(TEXT));
  assert.equal(await comeBack(), false);
});

test('a plan allowed for an hour ends after an hour, also for a tab that stays there', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { comeBack, outcome, questions } = await planned('allow_hour');
  assert.equal(await comeBack(), true);
  assert.equal(questions.length, 1);
  t.mock.timers.tick(61 * 60_000);
  assert.match(await outcome('get_page_text'), /DomainTransitionPausedError/);
  assert.equal(await comeBack(), false);
});

test('tabs_create_mcp: an answer for an hour is not an answer for where the address leads', async () => {
  const { call, person, questions } = await browser('deny', { allowedDomains: [] });
  person.first = ['allow_hour'];
  await assert.rejects(call('tabs_create_mcp', { url: TO_NEW }), /DomainTransitionPausedError/);
  assert.match(questions[1].summary, /a\.example → new\.example/);
});

test('parallel_extract gives nothing of a new site an address has led to, and all of the others', async () => {
  const { call, questions, person, permissions } = await browser();
  const read = async (args: object = {}) => (await call<{ pages: { status: string; error?: string; tabId?: number }[] }>('parallel_extract', { urls: [TO_NEW, A], ...args })).pages;
  const pages = await read();
  assert.deepEqual(pages.map((p) => p.status), ['blocked', 'ok']);
  assert.match(pages[0].error ?? '', /led to 'new\.example'.*has not allowed.*navigate/);
  assert.ok(!JSON.stringify(pages).includes(TEXT));
  assert.deepEqual(questions, []);

  // Whoever answered for the site once may also look at the tab that stays open.
  person.answers = 'allow_once';
  const [open] = await read({ urls: [NEW], closeAfter: false });
  person.answers = 'deny';
  assert.ok(JSON.stringify(await call('get_page_text', { tabId: open.tabId })).includes(TEXT));

  await permissions.setPreset('autopilot');
  assert.deepEqual((await read()).map((p) => p.status), ['ok', 'ok']);
});

test('web_search: nor of one that its address has led to, while the engines may move within their own name', async () => {
  const { call, outcome, tabId, questions } = await browser();
  const search = (args: object) => call<{ results: unknown[] }>('web_search', { query: 'x', ...args });
  await assert.rejects(search({ engine: 'custom', customUrlTemplate: `${TO_NEW}?q={query}` }), /led to 'new\.example'/);
  await assert.rejects(search({ engine: 'google' }), /led to 'new\.example'/);
  assert.equal((await search({ engine: 'bing', tabId })).results.length, 1);
  // The tab stays there, and the results are known already.
  assert.match(await outcome('get_page_text'), /A result/);
  assert.deepEqual(questions, []);
});

test('web_search in a tab waits for its turn there, and keeps to the tabs of the session', async () => {
  const { call, tabId, tabs, fake } = await browser();
  const waiting = call('computer', { tabId, action: 'wait', duration: 0.3 }).then(() => tabs.get(tabId)?.url);
  const searching = call('web_search', { query: 'x', engine: 'bing', tabId });
  assert.equal(await waiting, A);
  await searching;
  const mine = await fake.tabs.create({ url: A } as never);
  await assert.rejects(call('web_search', { query: 'x', engine: 'bing', tabId: mine.id }), /TabConfinement/);
});

test('a plan that was allowed once opens each of its sites one time', async () => {
  const { call, person, questions } = await browser('allow_once');
  const plan = await call<{ note?: string }>('update_plan', { domains: ['new.example', 'www.other.example'], approach: 'read' });
  assert.match(plan.note ?? '', /once/);
  person.answers = 'deny';
  const statuses = async (...urls: string[]) => (await call<{ pages: { status: string }[] }>('parallel_extract', { urls })).pages.map((p) => p.status);
  assert.ok(!(await statuses(NEW, 'https://other.example/')).includes('blocked'));
  assert.equal(questions.length, 1);
  assert.deepEqual(await statuses(NEW, 'https://other.example/'), ['blocked', 'blocked']);
});

test('a plan in Autopilot opens nothing for later', async () => {
  const { call, permissions, outcome, questions } = await browser('deny', { preset: 'autopilot' });
  await call('update_plan', { domains: ['new.example'], approach: 'read' });
  await permissions.setPreset('smart_guard');
  await outcome('navigate', { url: NEW });
  assert.equal(questions.length, 1);
});

test('console, network logs and read_network_body give nothing from a refused or closed site', async () => {
  const SECRET = 'account4711';
  const BANK = 'https://www.chase.com/';
  const setup = async (decision: ApprovalDecision = 'deny', blockedDomains: string[] = []) => {
    const person = { answers: decision };
    const env = openBrowser({
      answer: () => person.answers,
      sites: (url): Site | undefined => (url.startsWith('http') ? { html: page(landing(url)), url: landing(url) } : undefined),
      debug: (method, params, tabId) => {
        if (method === 'Page.navigate') {
          void env.fake.tabs.update(tabId, { url: String(params.url) });
          queueMicrotask(() => env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: env.tabs.get(tabId)?.url } }));
        }
        if (method === 'Network.getResponseBody') return { body: SECRET, base64Encoded: false };
        return method === 'Page.getLayoutMetrics' ? { cssVisualViewport: { zoom: 1 } } : {};
      },
    });
    await env.permissions.saveSettings({ allowedDomains: ['a.example'], blockedDomains });
    const tabId = await env.openTab(A);
    await env.call('read_console_messages', { tabId });
    env.questions.length = 0;
    const outcome = (tool: string, args: object = {}) => env.call(tool, { tabId, ...args }).then((out) => JSON.stringify(out), (err: Error) => `ERR ${err.message}`);
    const talk = (id: string, text: string, url: string) => {
      void env.emit(tabId, 'Runtime.consoleAPICalled', { type: 'log', args: [{ type: 'string', value: text }], timestamp: Date.now() });
      void env.emit(tabId, 'Network.requestWillBeSent', { requestId: id, type: 'XHR', request: { url, method: 'POST', headers: {}, postData: text } });
    };
    return { ...env, tabId, person, outcome, talk };
  };

  // Refused site with preserveLog: logs from A stay, logs and body from NEW are gone.
  for (const preserveLog of [true, false]) {
    const env = await setup();
    await env.outcome('read_console_messages', { preserveLog });
    env.talk('r0', 'kept-on-a', `${A}api/ok`);
    await env.outcome('navigate', { url: TO_NEW });
    env.talk('r1', SECRET, `${NEW}api/${SECRET}`);
    await env.outcome('navigate', { url: A });
    const logs = (await env.outcome('read_console_messages')) + (await env.outcome('read_network_requests'));
    assert.ok(!logs.includes(SECRET), `preserveLog=${preserveLog}: ${logs}`);
    if (preserveLog) assert.ok(logs.includes('kept-on-a'));
    env.person.answers = 'allow_once';
    const body = await env.outcome('read_network_body', { requestId: 'r1' });
    assert.match(body, /^ERR SecurityBlockedError/, `body preserveLog=${preserveLog}: ${body}`);
    assert.ok(!body.includes(SECRET));
  }

  // Refused site followed by about:blank (without and with preserveLog).
  for (const preserveLog of [false, true]) {
    const env = await setup();
    await env.outcome('read_console_messages', { preserveLog });
    await env.outcome('navigate', { url: TO_NEW });
    env.talk('r1', SECRET, `${NEW}api/${SECRET}`);
    await env.outcome('navigate', { url: 'about:blank' });
    const logs = (await env.outcome('read_console_messages')) + (await env.outcome('read_network_requests'));
    assert.ok(!logs.includes(SECRET), `about:blank preserveLog=${preserveLog}: ${logs}`);
    env.person.answers = 'allow_once';
    const body = await env.outcome('read_network_body', { requestId: 'r1' });
    assert.match(body, /^ERR SecurityBlockedError/);
  }

  // Blocked site (paypal.com) and blocked path on an allowed domain (a.example/admin) with preserveLog.
  for (const [closedUrl, blockedDomains] of [[BANK, []], [`${A}admin`, ['a.example/admin']]] as [string, string[]][]) {
    const env = await setup('deny', blockedDomains);
    await env.outcome('read_console_messages', { preserveLog: true });
    await env.fake.tabs.update(env.tabId, { url: closedUrl });
    await env.emit(env.tabId, 'Page.frameNavigated', { frame: { id: 'main', url: closedUrl } });
    env.talk('r1', SECRET, `${closedUrl}api/${SECRET}`);
    await env.outcome('navigate', { url: A });
    const logs = (await env.outcome('read_console_messages')) + (await env.outcome('read_network_requests'));
    assert.ok(!logs.includes(SECRET), `${closedUrl}: ${logs}`);
    env.person.answers = 'allow_once';
    assert.match(await env.outcome('read_network_body', { requestId: 'r1' }), /^ERR SecurityBlockedError/);
  }

  // An allowed visit with preserveLog keeps its logs.
  const allowed = await setup('allow_once');
  await allowed.outcome('read_console_messages', { preserveLog: true });
  await allowed.outcome('navigate', { url: TO_NEW });
  allowed.talk('r1', 'seen-when-allowed', `${NEW}api/seen`);
  await allowed.outcome('navigate', { url: A });
  assert.ok((await allowed.outcome('read_console_messages')).includes('seen-when-allowed'));
});

test('video takes no frame of a refused or closed site, and keeps recording after returning', async () => {
  const BANK = 'https://www.chase.com/';
  for (const [kind, target] of [['refused', TO_NEW], ['blocked', BANK]] as const) {
    const env = await browser();
    const offscreen: string[] = [];
    const { sendMessage } = env.fake.runtime as unknown as { sendMessage: (m: { type: string }) => Promise<unknown> };
    Object.assign(env.fake.runtime, {
      sendMessage: async (message: { type: string; tabId?: number }) => {
        if (/^SCREENCAST/.test(message.type)) {
          offscreen.push(`${message.type} ${env.tabs.get(message.tabId ?? -1)?.url}`);
          return { success: true, byteLength: 3, width: 1, height: 1, frameCount: offscreen.length, durationMs: 1, base64: 'QUJD' };
        }
        return sendMessage(message);
      },
    });
    await env.outcome('capture_page', { mode: 'screencast_start' });
    const frame = (sessionId: number) => env.emit(env.tabId, 'Page.screencastFrame', { data: 'x', sessionId });
    await frame(1);
    if (kind === 'blocked') {
      await env.fake.tabs.update(env.tabId, { url: target });
      await env.emit(env.tabId, 'Page.frameNavigated', { frame: { id: 'main', url: target } });
    } else await env.outcome('navigate', { url: target });
    await frame(2);
    await env.outcome('navigate', { url: A });
    await frame(3);
    env.questions.length = 0;
    await env.outcome('capture_page', { mode: 'screencast_stop' });
    assert.deepEqual(
      offscreen.filter((m) => /FRAME/.test(m)),
      [`SCREENCAST_FRAME ${A}`, `SCREENCAST_FRAME ${A}`],
      kind
    );
    // Chrome must receive ack for every frame, including the skipped one, so frames keep arriving after returning.
    const acked = env.commands.filter((c) => c.method === 'Page.screencastFrameAck').map((c) => c.params.sessionId);
    assert.deepEqual(acked, [1, 2, 3], kind);
  }
});

test('handle_dialog get_last hides a dialog from a refused or closed site', async () => {
  const SECRET = 'secret-dialog-4711';
  const env = await browser();
  await env.outcome('navigate', { url: TO_NEW });
  await env.emit(env.tabId, 'Page.javascriptDialogOpening', { type: 'alert', message: SECRET, url: NEW });
  await env.emit(env.tabId, 'Page.javascriptDialogClosed', {});
  await env.outcome('navigate', { url: A });
  env.questions.length = 0;
  const out = await env.outcome('handle_dialog', { action: 'get_last' });
  assert.ok(!out.includes(SECRET), out);
  assert.match(out, /"dialog":null/);

  // A dialog on an allowed site is still returned.
  await env.emit(env.tabId, 'Page.javascriptDialogOpening', { type: 'alert', message: 'hello-a', url: A });
  await env.emit(env.tabId, 'Page.javascriptDialogClosed', {});
  assert.match(await env.outcome('handle_dialog', { action: 'get_last' }), /hello-a/);
});

test('navigate leaves a refused site with an open dialog by cancelling it, and does not touch it on a refused move', async () => {
  const env = await browser();
  await env.outcome('navigate', { url: TO_NEW });
  await env.emit(env.tabId, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Delete everything?', url: NEW });
  env.commands.length = 0;

  // Reloading or going to a blocked or refused address does not dismiss the dialog.
  assert.match(await env.outcome('navigate', { url: 'reload' }), /DialogOpenError/);
  assert.match(await env.outcome('navigate', { url: 'https://www.chase.com/' }), /SecurityBlockedError/);
  assert.match(await env.outcome('navigate', { url: 'https://other-new.example/' }), /PermissionDeniedError/);
  assert.deepEqual(env.commands.filter((c) => c.method === 'Page.handleJavaScriptDialog'), []);

  // Leaving to an allowed site cancels the dialog (accept: false) and navigates away.
  const left = await env.outcome('navigate', { url: A });
  assert.match(left, /"status":"navigated"/);
  assert.deepEqual(
    env.commands.filter((c) => c.method === 'Page.handleJavaScriptDialog').map((c) => c.params),
    [{ accept: false, promptText: undefined }]
  );
  assert.match(await env.outcome('get_page_text'), /text of a/);
});

test('the next field of a form is not filled in on the site the page has gone to after the first one', async () => {
  const html = '<title>t</title><input id="name" aria-label="Name"><input id="city" aria-label="City">';
  const { call, fake, openTab, pageOf, permissions } = openBrowser({ sites: (url) => (url.startsWith('http') ? html : undefined) });
  await permissions.saveSettings({ allowedDomains: ['a.example', 'b.example'] });
  const tabId = await openTab(A);
  await call('read_page', { tabId, filter: 'all' });
  pageOf(tabId).document.getElementById('name')!.addEventListener('change', () => void fake.tabs.update(tabId, { url: 'https://b.example/' }));
  const told = await call('form_input', { tabId, fields: [{ selector: '#name', value: 'x' }, { selector: '#city', value: 'Riga' }] }).then(() => '', (err: Error) => err.message);
  assert.match(told, /went from 'a\.example' to 'b\.example'/);
  assert.equal((pageOf(tabId).document.getElementById('city') as HTMLInputElement).value, '');
});

test('parallel_extract: a page that is read without a tab and leads to a new site gives nothing', async (t) => {
  const { call, permissions } = openBrowser({ answer: () => 'deny', sites: () => undefined });
  await permissions.saveSettings({ allowedDomains: ['addons.mozilla.org'] });
  const { fetch } = globalThis;
  t.after(() => void (globalThis.fetch = fetch));
  globalThis.fetch = (async () => {
    const res = new Response('<title>x</title><p>text of the new site</p>', { headers: { 'content-type': 'text/html' } });
    Object.defineProperty(res, 'url', { value: NEW });
    return res;
  }) as typeof fetch;
  const out = JSON.stringify(await call('parallel_extract', { urls: ['https://addons.mozilla.org/x'] }));
  assert.match(out, /"status":"blocked"/);
  assert.ok(!out.includes('text of the new site'));
});

test('a blank window opened by a refused or closed site asks or is blocked until left', async () => {
  const SECRET = 'blank-secret-4711';
  const env = openBrowser({
    answer: () => 'deny',
    sites: (url): Site | undefined =>
      /^http|^about:blank#new/.test(url)
        ? { html: `<title>${SECRET}</title><main><p>${SECRET}</p><button id="b">Go</button></main>`, url: url === TO_NEW ? NEW : url }
        : undefined,
    debug: (method, params, tabId) => {
      if (method === 'Page.navigate') {
        void env.fake.tabs.update(tabId, { url: String(params.url) });
        queueMicrotask(() => env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: env.tabs.get(tabId)?.url } }));
      }
      return method === 'Page.getLayoutMetrics' ? { cssVisualViewport: { zoom: 1 } } : {};
    },
  });
  await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
  const tabId = await env.openTab(A);
  env.tabGroups.registerListeners();
  await env.call('navigate', { tabId, url: TO_NEW }).catch(() => {});

  const { id } = await env.fake.tabs.create({ url: 'about:blank#new', groupId: env.tabs.get(tabId)?.groupId } as never);
  await env.fire('tabs.onCreated', { ...env.tabs.get(id as number), openerTabId: tabId });
  env.questions.length = 0;
  const read = await env.call('get_page_text', { tabId: id }).then((r) => JSON.stringify(r), (err: Error) => `ERR ${err.message}`);
  const click = await env.call('computer', { tabId: id, action: 'left_click', coordinate: [1, 1] }).then((r) => JSON.stringify(r), (err: Error) => `ERR ${err.message}`);
  assert.match(read, /^ERR DomainTransitionPausedError/);
  assert.ok(!read.includes(SECRET));
  assert.match(click, /^ERR DomainTransitionPausedError/);
  assert.equal(env.questions.length, 2);

  // Leaving to an allowed real page clears the opener association without asking again.
  await env.call('navigate', { tabId: id, url: A });
  assert.equal(env.questions.length, 2);
});

test('workflow_recorder start asks on a refused site and gives nothing when denied', async () => {
  const env = await browser();
  await env.outcome('navigate', { url: TO_NEW });
  env.questions.length = 0;
  const out = await env.outcome('workflow_recorder', { action: 'start' });
  assert.match(out, /DomainTransitionPausedError/);
  assert.ok(!out.includes('"status":"recording"'));
  assert.equal(env.workflows.getActiveRecordings().length, 0);
  assert.equal(env.questions.length, 1);
});

test('web_search allows country domains with two-part endings and still refuses other sites', async () => {
  const serpHtml = '<title>x</title><div class="g"><a href="https://found.example/"><h3>A result</h3></a></div><li class="serp-item"><h2><a href="https://found.example/">A result</a></h2></li>';
  for (const [engine, to, ok] of [
    ['google', 'https://www.google.co.uk/search?q=x', true],
    ['google', 'https://www.google.com.hk/search?q=x', true],
    ['yandex', 'https://yandex.com.tr/search/?text=x', true],
    ['google', 'https://google.evil.co.uk/search?q=x', false],
  ] as const) {
    const env = openBrowser({
      answer: () => 'deny',
      sites: (url) => (url.startsWith('http') ? { html: serpHtml, url: /google|yandex/.test(url) ? to : url } : undefined),
    });
    await env.openTab(A);
    const out = await env.call<{ results: unknown[] }>('web_search', { query: 'x', engine }).then((r) => `${r.results.length}`, (e: Error) => e.message);
    if (ok) assert.equal(out, '1', to);
    else assert.match(out, /DomainTransitionPausedError/, to);
  }
});

test('logs attribute every console and network entry at arrival and filter at read time (redirects, fragments, delayed console, iframes, OAuth, caps)', async () => {
  const SECRET = 'SECRET_LEAK_9981';
  const BANK = 'https://www.chase.com/';
  const makeEnv = (decision: ApprovalDecision = 'deny') => {
    const person = { answers: decision };
    const env = openBrowser({
      answer: () => person.answers,
      sites: (url): Site | undefined => (url.startsWith('http') ? { html: page(landing(url)), url: landing(url) } : undefined),
      debug: (method, params, tabId) => {
        if (method === 'Page.navigate') {
          void env.fake.tabs.update(tabId, { url: String(params.url) });
          queueMicrotask(() => env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: env.tabs.get(tabId)?.url } }));
        }
        if (method === 'Network.getResponseBody') return { body: `{"secret":"${SECRET}"}`, base64Encoded: false };
        return method === 'Page.getLayoutMetrics' ? { cssVisualViewport: { zoom: 1 } } : {};
      },
    });
    return { env, person };
  };

  // P2-1: HTTP redirect bounce A -> chase.com (302) -> A/callback
  {
    const { env } = makeEnv('deny');
    await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
    const tabId = await env.openTab(A);
    await env.call('read_console_messages', { tabId, preserveLog: false });
    await env.emit(tabId, 'Network.requestWillBeSent', {
      requestId: 'nav-1',
      loaderId: 'nav-1',
      type: 'Document',
      documentURL: `${BANK}sso?user=${SECRET}`,
      request: { url: `${BANK}sso?user=${SECRET}`, method: 'GET', headers: {} },
    });
    await env.emit(tabId, 'Network.requestWillBeSent', {
      requestId: 'nav-1',
      loaderId: 'nav-1',
      type: 'Document',
      documentURL: `${A}callback`,
      request: { url: `${A}callback`, method: 'GET', headers: {} },
      redirectResponse: { status: 302, statusText: 'Found', headers: { location: `${A}callback`, 'x-acct': SECRET } },
    });
    await env.fake.tabs.update(tabId, { url: `${A}callback` });
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: `${A}callback` } });
    const net = JSON.stringify(await env.call('read_network_requests', { tabId }));
    const har = JSON.stringify(await env.call('read_network_requests', { tabId, format: 'har' }));
    assert.ok(!net.includes(SECRET), `P2-1 net leaked: ${net}`);
    assert.ok(!har.includes(SECRET), `P2-1 har leaked: ${har}`);
  }

  // P2-2: Refused site URL with #hash fragment + preserveLog
  {
    const { env } = makeEnv('deny');
    await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
    const tabId = await env.openTab(A);
    await env.call('read_network_requests', { tabId, preserveLog: true });
    await env.emit(tabId, 'Network.requestWillBeSent', {
      requestId: 'doc-1',
      loaderId: 'doc-1',
      type: 'Document',
      request: { url: `${NEW}private`, method: 'POST', headers: {}, postData: `note=${SECRET}` },
    });
    await env.fake.tabs.update(tabId, { url: `${NEW}private#section1` });
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: `${NEW}private#section1` } });
    await env.call('navigate', { tabId, url: A });
    const net = JSON.stringify(await env.call('read_network_requests', { tabId }));
    assert.ok(!net.includes(SECRET), `P2-2 leaked: ${net}`);
  }

  // P2-3: Refused site redirect B1 -> B2 + preserveLog
  {
    const { env } = makeEnv('deny');
    await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
    const tabId = await env.openTab(A);
    await env.call('read_network_requests', { tabId, preserveLog: true });
    await env.emit(tabId, 'Network.requestWillBeSent', {
      requestId: 'nav-b',
      loaderId: 'nav-b',
      type: 'Document',
      request: { url: `${NEW}step1`, method: 'POST', headers: {}, postData: SECRET },
    });
    await env.emit(tabId, 'Network.requestWillBeSent', {
      requestId: 'nav-b',
      loaderId: 'nav-b',
      type: 'Document',
      request: { url: `${NEW}step2`, method: 'GET', headers: {} },
      redirectResponse: { status: 302, statusText: 'Found', headers: { location: `${NEW}step2`, 'x-info': SECRET } },
    });
    await env.fake.tabs.update(tabId, { url: `${NEW}step2` });
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: `${NEW}step2` } });
    await env.call('navigate', { tabId, url: A });
    const net = JSON.stringify(await env.call('read_network_requests', { tabId }));
    assert.ok(!net.includes(SECRET), `P2-3 leaked: ${net}`);
  }

  // P2-4: Delayed console message from refused site arriving after Page.frameNavigated(A)
  {
    const { env } = makeEnv('deny');
    await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
    const tabId = await env.openTab(A);
    await env.call('read_console_messages', { tabId, preserveLog: false });
    await env.fake.tabs.update(tabId, { url: NEW });
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: NEW } });
    await env.call('navigate', { tabId, url: A });
    await env.emit(tabId, 'Runtime.consoleAPICalled', {
      type: 'log',
      args: [{ type: 'string', value: SECRET }],
      stackTrace: { callFrames: [{ url: `${NEW}unload.js`, lineNumber: 1 }] },
      timestamp: Date.now(),
    });
    const logs = JSON.stringify(await env.call('read_console_messages', { tabId }));
    assert.ok(!logs.includes(SECRET), `P2-4 leaked: ${logs}`);
  }

  // P2-5: Console emitted before startRecording / frameNavigated while on refused site
  {
    const { env } = makeEnv('deny');
    await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
    const tabId = await env.openTab(A);
    await env.fake.tabs.update(tabId, { url: NEW });
    await env.cdp.ensureAttached(tabId);
    await env.emit(tabId, 'Runtime.consoleAPICalled', {
      type: 'log',
      args: [{ type: 'string', value: SECRET }],
      stackTrace: { callFrames: [{ url: `${NEW}app.js`, lineNumber: 1 }] },
      timestamp: Date.now(),
    });
    await env.call('navigate', { tabId, url: A });
    const logs = JSON.stringify(await env.call('read_console_messages', { tabId }));
    assert.ok(!logs.includes(SECRET), `P2-5 leaked: ${logs}`);
  }

  // P2-6 + subframe policy: blocked iframe (chase.com) hidden, unknown iframe (widget.example) shown, cross-origin XHR from A shown
  {
    const { env, person } = makeEnv('deny');
    await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
    const tabId = await env.openTab(A);
    await env.call('read_console_messages', { tabId });
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: A } });
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'sub-bank', parentId: 'main', url: `${BANK}embed` } });
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'sub-widget', parentId: 'main', url: 'https://widget.example/embed' } });
    await env.emit(tabId, 'Runtime.consoleAPICalled', {
      type: 'log',
      args: [{ type: 'string', value: `iframe-console-${SECRET}` }],
      stackTrace: { callFrames: [{ url: `${BANK}embed.js`, lineNumber: 5 }] },
    });
    await env.emit(tabId, 'Runtime.consoleAPICalled', {
      type: 'log',
      args: [{ type: 'string', value: 'widget-console-ok' }],
      stackTrace: { callFrames: [{ url: 'https://widget.example/embed.js', lineNumber: 2 }] },
    });
    await env.emit(tabId, 'Network.requestWillBeSent', {
      requestId: 'iframe-xhr',
      type: 'XHR',
      documentURL: `${BANK}embed`,
      request: { url: `${BANK}api/balance`, method: 'POST', headers: {}, postData: `card=${SECRET}` },
    });
    await env.emit(tabId, 'Network.requestWillBeSent', {
      requestId: 'widget-xhr',
      type: 'XHR',
      documentURL: 'https://widget.example/embed',
      request: { url: 'https://widget.example/api/ping', method: 'GET', headers: {} },
    });
    await env.emit(tabId, 'Network.requestWillBeSent', {
      requestId: 'third-party-xhr',
      type: 'XHR',
      documentURL: A,
      request: { url: 'https://api.other.example/data', method: 'GET', headers: {} },
    });

    const cons = JSON.stringify(await env.call('read_console_messages', { tabId }));
    const net = JSON.stringify(await env.call('read_network_requests', { tabId }));
    person.answers = 'allow_once';
    const bankBody = await env.call('read_network_body', { tabId, requestId: 'iframe-xhr' }).then((r) => JSON.stringify(r), (e: Error) => `ERR ${e.message}`);
    const widgetBody = await env.call('read_network_body', { tabId, requestId: 'widget-xhr' }).then((r) => JSON.stringify(r), (e: Error) => `ERR ${e.message}`);
    assert.ok(!cons.includes(SECRET), `P2-6 console leaked: ${cons}`);
    assert.ok(cons.includes('widget-console-ok'), `unknown iframe console must be shown: ${cons}`);
    assert.ok(!net.includes(SECRET), `P2-6 net leaked: ${net}`);
    assert.ok(net.includes('widget.example/api/ping'), `unknown iframe XHR must be shown: ${net}`);
    assert.ok(net.includes('api.other.example/data'), `allowed page XHR to other origin must be shown: ${net}`);
    assert.match(bankBody, /^ERR SecurityBlockedError/, `P2-6 body leaked: ${bankBody}`);
    assert.ok(!widgetBody.startsWith('ERR '), `unknown iframe body on allowed page should be readable: ${widgetBody}`);
  }

  // P3-1: Ordinary OAuth login through allow_once site back to A with preserveLog keeps SSO logs
  {
    const { env } = makeEnv('allow_once');
    await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
    const tabId = await env.openTab(A);
    await env.call('read_console_messages', { tabId, preserveLog: true });
    await env.call('navigate', { tabId, url: TO_NEW });
    await env.emit(tabId, 'Runtime.consoleAPICalled', {
      type: 'log',
      args: [{ type: 'string', value: 'SSO_ALLOWED_LOG' }],
      timestamp: Date.now(),
    });
    await env.fake.tabs.update(tabId, { url: A });
    env.permissions.settleSite('s', tabId, A);
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: A } });
    const logs = JSON.stringify(await env.call('read_console_messages', { tabId }));
    assert.ok(logs.includes('SSO_ALLOWED_LOG'), `P3-1 lost allow_once SSO log: ${logs}`);
  }

  // P3-2: PageLog maps stay bounded under heavy traffic across SPA transitions on a closed path
  {
    const { env } = makeEnv('deny');
    await env.permissions.saveSettings({ allowedDomains: ['a.example'], blockedDomains: ['a.example/admin'] });
    const tabId = await env.openTab(A);
    await env.call('read_network_requests', { tabId });
    await env.fake.tabs.update(tabId, { url: `${A}admin#0` });
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: `${A}admin#0` } });
    for (let i = 1; i <= 2500; i++) {
      await env.emit(tabId, 'Network.requestWillBeSent', {
        requestId: `req-${i}`,
        type: 'XHR',
        request: { url: `${A}admin/api/${i}`, method: 'GET', headers: {} },
      });
      if (i % 50 === 0) {
        await env.emit(tabId, 'Page.navigatedWithinDocument', { frameId: 'main', url: `${A}admin#${i}` });
      }
    }
    await env.call('navigate', { tabId, url: A });
    const net = JSON.stringify(await env.call('read_network_requests', { tabId }));
    assert.ok(!net.includes('/admin/api/'), `SPA closed path leaked: ${net}`);
    const log = (env.cdp as unknown as {
      log: {
        requestSource?: Map<number, Map<string, unknown>>;
        withheld?: Map<number, Set<string>>;
        frameUrls?: Map<number, Map<string, string>>;
        contextInfo?: Map<number, Map<number, unknown>>;
        visitedMainSites?: Map<number, Set<string>>;
      };
    }).log;
    assert.ok((log.requestSource?.get(tabId)?.size ?? 0) <= 2000, 'requestSource exceeded cap');
    assert.ok((log.withheld?.get(tabId)?.size ?? 0) <= 2000, 'withheld exceeded cap');
    // Also check frameUrls, contextInfo and visitedMainSites caps.
    for (let i = 1; i <= 600; i++) {
      await env.emit(tabId, 'Page.frameNavigated', { frame: { id: `sub-${i}`, parentId: 'main', url: `https://sub${i}.example/` } });
      await env.emit(tabId, 'Runtime.executionContextCreated', { context: { id: i, origin: `https://sub${i}.example`, auxData: { frameId: `sub-${i}` } } });
    }
    assert.ok((log.frameUrls?.get(tabId)?.size ?? 0) <= 200, 'frameUrls exceeded cap');
    assert.ok((log.contextInfo?.get(tabId)?.size ?? 0) <= 500, 'contextInfo exceeded cap');
  }

  // Ordinary reload, SPA navigation, about:blank buffer clear, Document loaderId attribution, and redacted dialog URL (WARNING 1 parts 3, 4, 5, 10)
  {
    const { env } = makeEnv('deny');
    await env.permissions.saveSettings({ allowedDomains: ['a.example'], blockedDomains: ['a.example/admin'] });
    const tabId = await env.openTab(`${A}home`);
    await env.call('read_console_messages', { tabId });
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: `${A}home` } });
    await env.emit(tabId, 'Runtime.consoleAPICalled', { type: 'log', args: [{ type: 'string', value: 'BEFORE_RELOAD' }] });
    await env.emit(tabId, 'Network.requestWillBeSent', { requestId: 'pre-reload', type: 'XHR', documentURL: `${A}home`, request: { url: `${A}api/1`, method: 'GET', headers: {} } });

    // Ordinary same-site reload keeps allowed pre-reload and post-reload entries intact.
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: `${A}home` } });
    await env.emit(tabId, 'Runtime.consoleAPICalled', { type: 'log', args: [{ type: 'string', value: 'AFTER_RELOAD' }] });
    const afterReload = JSON.stringify(await env.call('read_console_messages', { tabId }));
    assert.ok(afterReload.includes('BEFORE_RELOAD') && afterReload.includes('AFTER_RELOAD'), `reload buffer behavior wrong: ${afterReload}`);

    // SPA navigation (Page.navigatedWithinDocument) to blocked path hides its entries, and back to allowed shows new ones.
    await env.emit(tabId, 'Page.navigatedWithinDocument', { frameId: 'main', url: `${A}admin` });
    await env.emit(tabId, 'Runtime.consoleAPICalled', { type: 'log', args: [{ type: 'string', value: 'SPA_ADMIN_SECRET' }] });
    await env.emit(tabId, 'Page.navigatedWithinDocument', { frameId: 'main', url: `${A}home` });
    await env.emit(tabId, 'Runtime.consoleAPICalled', { type: 'log', args: [{ type: 'string', value: 'SPA_HOME_OK' }] });
    const spaLogs = JSON.stringify(await env.call('read_console_messages', { tabId }));
    assert.ok(!spaLogs.includes('SPA_ADMIN_SECRET') && spaLogs.includes('SPA_HOME_OK'), `SPA log filtering wrong: ${spaLogs}`);

    // Document request with loaderId === requestId is attributed to its target URL (NEW), not stale documentURL (A).
    await env.emit(tabId, 'Network.requestWillBeSent', {
      requestId: 'doc-nav-1',
      loaderId: 'doc-nav-1',
      type: 'Document',
      documentURL: `${A}home`,
      request: { url: `${NEW}secret-doc`, method: 'GET', headers: {} },
    });
    const docNet = JSON.stringify(await env.call('read_network_requests', { tabId }));
    assert.ok(!docNet.includes('secret-doc'), `Document loaderId request leaked: ${docNet}`);

    // Navigating to about:blank without preserveLog clears allowed buffers.
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: 'about:blank' } });
    const blankCons = JSON.stringify(await env.call('read_console_messages', { tabId }));
    assert.ok(!blankCons.includes('SPA_HOME_OK'), `about:blank with preserveLog=false should clear buffers: ${blankCons}`);

    // Dialog on allowed page whose URL contains a protected secret: get_last still recognizes the real site via lastDialogUrls while redacting the secret.
    const secretUrl = `${A}?token=${SECRET}`;
    await env.fake.tabs.update(tabId, { url: secretUrl });
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: secretUrl } });
    await env.emit(tabId, 'Page.javascriptDialogOpening', { type: 'alert', message: 'Order saved', url: secretUrl });
    await env.emit(tabId, 'Page.javascriptDialogClosed', {});
    const last = JSON.stringify(await env.call('handle_dialog', { tabId, action: 'get_last' }));
    assert.ok(last.includes('Order saved'), `get_last should return dialog on allowed site even with secret in URL: ${last}`);
  }

  // Entries with no known site stay hidden; executionContextCreated attributes subframe console entries.
  {
    const { env } = makeEnv('deny');
    await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
    const tabId = await env.openTab(A);
    // Emit before ensureAttached / frameNavigated so mainUrl is unknown and event has no URL.
    await env.emit(tabId, 'Runtime.consoleAPICalled', { type: 'log', args: [{ type: 'string', value: 'UNKNOWN_SITE_CONSOLE' }] });
    await env.emit(tabId, 'Network.requestWillBeSent', { requestId: 'unknown-req', type: 'XHR', request: { url: 'https://a.example/x', method: 'GET', headers: {} } });
    const cons0 = JSON.stringify(await env.call('read_console_messages', { tabId }));
    const net0 = JSON.stringify(await env.call('read_network_requests', { tabId }));
    assert.ok(!cons0.includes('UNKNOWN_SITE_CONSOLE'), `unknown-site console leaked: ${cons0}`);
    assert.ok(!net0.includes('unknown-req'), `unknown-site network leaked: ${net0}`);

    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: A } });
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'sub-ctx', parentId: 'main', url: `${BANK}frame` } });
    await env.emit(tabId, 'Runtime.executionContextCreated', { context: { id: 99, origin: BANK, auxData: { frameId: 'sub-ctx' } } });
    await env.emit(tabId, 'Runtime.consoleAPICalled', { executionContextId: 99, type: 'log', args: [{ type: 'string', value: `ctx-${SECRET}` }] });
    const cons1 = JSON.stringify(await env.call('read_console_messages', { tabId }));
    assert.ok(!cons1.includes(SECRET), `blocked executionContext leaked: ${cons1}`);
  }

  // P2-A: Delayed main-frame request (or request from previously visited main site) arriving after returning to A belongs to its documentURL, not A.
  {
    const { env } = makeEnv('deny');
    await env.permissions.saveSettings({ allowedDomains: ['a.example'], confirmNetworkBody: false });
    const tabId = await env.openTab(A);
    await env.call('read_network_requests', { tabId, preserveLog: true });
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: A } });
    await env.fake.tabs.update(tabId, { url: NEW });
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: NEW } });
    await env.call('navigate', { tabId, url: A });
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: A } });

    // 1) Delayed beacon with frameId === 'main'
    await env.emit(tabId, 'Network.requestWillBeSent', {
      requestId: 'late-main-1',
      frameId: 'main',
      type: 'Ping',
      documentURL: `${NEW}private`,
      request: { url: `${NEW}api/beacon?tok=${SECRET}`, method: 'POST', headers: { 'x-user': SECRET }, postData: `secret=${SECRET}` },
    });
    // 2) Delayed keepalive fetch without frameId from previously visited main site NEW
    await env.emit(tabId, 'Network.requestWillBeSent', {
      requestId: 'late-main-2',
      type: 'Fetch',
      documentURL: `${NEW}private`,
      request: { url: `${NEW}api/keepalive?tok=${SECRET}`, method: 'POST', headers: {} },
    });

    const net = JSON.stringify(await env.call('read_network_requests', { tabId }));
    assert.ok(!net.includes(SECRET) && !net.includes('api/beacon') && !net.includes('api/keepalive'), `P2-A leaked delayed main-frame request: ${net}`);
    await assert.rejects(env.call('read_network_body', { tabId, requestId: 'late-main-1' }), /SecurityBlockedError/);
    await assert.rejects(env.call('read_network_body', { tabId, requestId: 'late-main-2' }), /SecurityBlockedError/);
  }

  // P2-B: Cross-origin request (direct or after redirect) from allowed page to a BLOCKED site is hidden (with headers) and body refused,
  // while requests to ordinary non-allowed API/CDN/login sites remain visible and readable.
  {
    const { env } = makeEnv('allow_session');
    await env.permissions.saveSettings({ allowedDomains: ['a.example'], confirmNetworkBody: false });
    const tabId = await env.openTab(A);
    await env.call('read_network_requests', { tabId });
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: A } });

    // 1) Direct fetch to blocked chase.com
    await env.emit(tabId, 'Network.requestWillBeSent', {
      requestId: 'x-bank-direct',
      frameId: 'main',
      type: 'Fetch',
      documentURL: A,
      request: { url: `${BANK}api/account`, method: 'GET', headers: { 'x-bank-req': SECRET } },
    });
    await env.emit(tabId, 'Network.responseReceived', {
      requestId: 'x-bank-direct',
      response: { status: 200, statusText: 'OK', mimeType: 'application/json', headers: { 'x-acct': SECRET } },
    });

    // 2) Redirect from allowed page to blocked chase.com
    await env.emit(tabId, 'Network.requestWillBeSent', {
      requestId: 'x-bank-redir',
      frameId: 'main',
      type: 'Fetch',
      documentURL: A,
      request: { url: `${A}bounce`, method: 'GET', headers: {} },
    });
    await env.emit(tabId, 'Network.requestWillBeSent', {
      requestId: 'x-bank-redir',
      frameId: 'main',
      type: 'Fetch',
      documentURL: A,
      redirectResponse: { status: 302, statusText: 'Found', headers: { location: `${BANK}api/redir` } },
      request: { url: `${BANK}api/redir`, method: 'GET', headers: { 'x-redir-req': SECRET } },
    });
    await env.emit(tabId, 'Network.responseReceived', {
      requestId: 'x-bank-redir',
      response: { status: 200, statusText: 'OK', mimeType: 'application/json', headers: { 'x-redir-res': SECRET } },
    });

    // 3) Ordinary non-allowed (not blocked) API, CDN, and login requests stay visible and readable
    for (const [id, url] of [
      ['ok-api', 'https://api.service.example/v1/items'],
      ['ok-cdn', 'https://cdn.assets.example/app.js'],
      ['ok-login', 'https://login.provider.example/oauth/status'],
    ]) {
      await env.emit(tabId, 'Network.requestWillBeSent', {
        requestId: id,
        frameId: 'main',
        type: 'Fetch',
        documentURL: A,
        request: { url, method: 'GET', headers: {} },
      });
      await env.emit(tabId, 'Network.responseReceived', {
        requestId: id,
        response: { status: 200, statusText: 'OK', mimeType: 'application/json', headers: {} },
      });
    }

    const net = JSON.stringify(await env.call('read_network_requests', { tabId }));
    const har = JSON.stringify(await env.call('read_network_requests', { tabId, exportHar: true }));
    assert.ok(!net.includes('chase.com') && !net.includes(SECRET), `P2-B leaked blocked target/headers in network list: ${net}`);
    assert.ok(!har.includes('chase.com') && !har.includes(SECRET), `P2-B leaked blocked target/headers in HAR: ${har}`);
    await assert.rejects(env.call('read_network_body', { tabId, requestId: 'x-bank-direct' }), /SecurityBlockedError/);
    await assert.rejects(env.call('read_network_body', { tabId, requestId: 'x-bank-redir' }), /SecurityBlockedError/);

    for (const url of ['api.service.example/v1/items', 'cdn.assets.example/app.js', 'login.provider.example/oauth/status']) {
      assert.ok(net.includes(url), `ordinary non-blocked cross-origin request hidden: ${url}`);
    }
    const okBody = JSON.stringify(await env.call('read_network_body', { tabId, requestId: 'ok-api' }));
    assert.ok(okBody.includes('"requestId":"ok-api"'), `ordinary cross-origin body should be readable: ${okBody}`);
  }
});

test('screencast decides synchronously from debugger address and skips frames during navigation', async () => {
  const env = openBrowser({
    answer: () => 'deny',
    sites: (url): Site | undefined => (url.startsWith('http') ? { html: page(landing(url)), url: landing(url) } : undefined),
    debug: (method, params, tabId) => {
      if (method === 'Page.navigate') {
        void env.fake.tabs.update(tabId, { url: String(params.url) });
        queueMicrotask(() => env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: env.tabs.get(tabId)?.url } }));
      }
      return method === 'Page.getLayoutMetrics' ? { cssVisualViewport: { zoom: 1 } } : {};
    },
  });
  await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
  const tabId = await env.openTab(A);

  const frames: string[] = [];
  const { sendMessage } = env.fake.runtime as unknown as { sendMessage: (m: { type: string }) => Promise<unknown> };
  Object.assign(env.fake.runtime, {
    sendMessage: async (message: { type: string; data?: string }) => {
      if (message.type === 'SCREENCAST_FRAME') frames.push(String(message.data));
      if (/^SCREENCAST/.test(message.type)) return { success: true, byteLength: 3, width: 1, height: 1, frameCount: frames.length, durationMs: 1, base64: 'QUJD' };
      return sendMessage(message);
    },
  });

  await env.call('capture_page', { tabId, mode: 'screencast_start' });
  // Before mainFrameId is known: an iframe loading and finishing (or failing) must not leave screencast stuck.
  await env.emit(tabId, 'Page.frameStartedLoading', { frameId: 'early-iframe' });
  await env.emit(tabId, 'Network.requestWillBeSent', {
    requestId: 'early-sub-doc',
    loaderId: 'early-sub-doc',
    frameId: 'early-iframe',
    type: 'Document',
    documentURL: 'https://maps.example/embed',
    request: { url: 'https://maps.example/embed', method: 'GET', headers: {} },
  });
  await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'early-iframe', parentId: 'main', url: 'https://maps.example/embed' } });
  await env.emit(tabId, 'Page.screencastFrame', { data: 'FRAME_AFTER_EARLY_IFRAME', sessionId: 38 });
  assert.ok(frames.includes('FRAME_AFTER_EARLY_IFRAME'), `iframe before mainFrameId stuck video: ${JSON.stringify(frames)}`);

  // B22 + B24: a main-frame Document request (without frameStartedLoading) skips frames until frameStoppedLoading/loadingFailed clears it.
  await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: A } });
  await env.emit(tabId, 'Network.requestWillBeSent', {
    requestId: 'main-doc-abort',
    loaderId: 'main-doc-abort',
    frameId: 'main',
    type: 'Document',
    documentURL: NEW,
    request: { url: NEW, method: 'GET', headers: {} },
  });
  await env.emit(tabId, 'Page.screencastFrame', { data: 'FRAME_DURING_DOC_REQ', sessionId: 39 });
  assert.ok(!frames.includes('FRAME_DURING_DOC_REQ'), `B22: Document request did not pause video: ${JSON.stringify(frames)}`);
  await env.emit(tabId, 'Page.frameStoppedLoading', { frameId: 'main' });
  await env.emit(tabId, 'Page.screencastFrame', { data: 'FRAME_AFTER_STOP_LOAD', sessionId: 40 });
  assert.ok(frames.includes('FRAME_AFTER_STOP_LOAD'), `B24: frameStoppedLoading did not resume video: ${JSON.stringify(frames)}`);

  // P3-A: once mainFrameId is known, loading an iframe must NOT pause or break screencast.
  await env.emit(tabId, 'Network.requestWillBeSent', {
    requestId: 'sub-doc-1',
    loaderId: 'sub-doc-1',
    frameId: 'iframe-1',
    type: 'Document',
    documentURL: 'https://maps.example/embed',
    request: { url: 'https://maps.example/embed', method: 'GET', headers: {} },
  });
  await env.emit(tabId, 'Page.screencastFrame', { data: 'FRAME_DURING_IFRAME', sessionId: 41 });
  await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'iframe-1', parentId: 'main', url: 'https://maps.example/embed' } });
  await env.emit(tabId, 'Page.frameStoppedLoading', { frameId: 'iframe-1' });
  await env.emit(tabId, 'Page.screencastFrame', { data: 'FRAME_AFTER_IFRAME', sessionId: 42 });
  assert.ok(frames.includes('FRAME_DURING_IFRAME'), `P3-A: iframe marked main tab navigating: ${JSON.stringify(frames)}`);
  assert.ok(frames.includes('FRAME_AFTER_IFRAME'), `P3-A: iframe broke screencast permanently: ${JSON.stringify(frames)}`);

  // Frame during navigation (between frameStartedLoading and frameNavigated) is skipped.
  await env.emit(tabId, 'Page.frameStartedLoading', { frameId: 'main' });
  await env.emit(tabId, 'Page.screencastFrame', { data: 'FRAME_DURING_NAV', sessionId: 43 });
  assert.ok(!frames.includes('FRAME_DURING_NAV'), `took frame during navigation: ${JSON.stringify(frames)}`);

  // Move to refused site.
  await env.call('navigate', { tabId, url: TO_NEW }).catch(() => {});
  // Delay chrome.tabs.get while frame arrives on NEW and tab.url updates back to A (P2-10).
  const origGet = env.fake.tabs.get;
  let releaseGet!: () => void;
  let intercept = true;
  env.fake.tabs.get = (async (id: number) => {
    if (intercept && id === tabId) {
      intercept = false;
      await new Promise<void>((r) => (releaseGet = r));
    }
    return origGet(id);
  }) as typeof origGet;
  const pFrame = env.emit(tabId, 'Page.screencastFrame', { data: 'FRAME_OF_REFUSED_SITE', sessionId: 42 });
  await env.fake.tabs.update(tabId, { url: A });
  releaseGet?.();
  await pFrame;
  await new Promise((r) => setTimeout(r, 10));
  env.fake.tabs.get = origGet;
  assert.ok(!frames.includes('FRAME_OF_REFUSED_SITE'), `P2-10 leaked refused frame: ${JSON.stringify(frames)}`);

  // Once frameNavigated arrives for allowed A, frames resume.
  await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: A } });
  await env.emit(tabId, 'Page.screencastFrame', { data: 'FRAME_ON_A', sessionId: 43 });
  assert.ok(frames.includes('FRAME_ON_A'), `expected allowed frame after return: ${JSON.stringify(frames)}`);
});

test('dialogs keep their opening site, hide text on refused or closed sites, and scope policies to their site', async () => {
  const SECRET = 'SECRET_DIALOG_9981';
  const BANK = 'https://www.chase.com/';

  // P2-7: Dialog opened by refused site during navigate must NOT return dialog text from dispatch.ts catch
  {
    const env = openBrowser({
      answer: () => 'deny',
      sites: (url): Site | undefined => (url.startsWith('http') ? { html: page(landing(url)), url: landing(url) } : undefined),
      debug: (method, params, tabId) => {
        if (method === 'Page.navigate') {
          const target = String(params.url) === TO_NEW ? NEW : String(params.url);
          void env.fake.tabs.update(tabId, { url: target });
          if (target === NEW || target === BANK) {
            queueMicrotask(() => {
              void env.emit(tabId, 'Page.javascriptDialogOpening', {
                type: 'alert',
                message: `Sensitive alert from closed site: ${SECRET}`,
                url: target,
              });
            });
          }
          return {};
        }
        return method === 'Page.getLayoutMetrics' ? { cssVisualViewport: { zoom: 1 } } : {};
      },
    });
    await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
    const tabId = await env.openTab(A);
    const out = await env.call('navigate', { tabId, url: TO_NEW }).then((r) => JSON.stringify(r), (e: Error) => `ERR ${e.message}`);
    assert.ok(!out.includes(SECRET), `P2-7 leaked dialog from refused site: ${out}`);
    assert.match(out, /^ERR /, `P2-7 expected error, got: ${out}`);
  }

  // P2-8: Dialog policy (set_policy accept=true) set on allowed site does NOT accept dialogs on another site
  {
    const env = await browser();
    await env.call('handle_dialog', { tabId: env.tabId, action: 'set_policy', accept: true, promptText: 'yes' });
    env.commands.length = 0;
    await env.fake.tabs.update(env.tabId, { url: BANK });
    await env.emit(env.tabId, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Continue with this action?', url: BANK });
    assert.deepEqual(env.commands.filter((c) => c.method === 'Page.handleJavaScriptDialog'), [], 'P2-8 auto-accepted dialog on blocked site');

    // Also does NOT fire on another allowed domain b.example.
    await env.permissions.saveSettings({ allowedDomains: ['a.example', 'b.example'] });
    await env.emit(env.tabId, 'Page.javascriptDialogClosed', {});
    await env.emit(env.tabId, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Continue?', url: 'https://b.example/' });
    assert.deepEqual(env.commands.filter((c) => c.method === 'Page.handleJavaScriptDialog'), [], 'dialog policy must hold only on the site where it was set');
  }

  // P2-9: handle_dialog get_last when event.url is empty does NOT fall back to later allowed tab.url
  {
    const env = await browser();
    await env.outcome('navigate', { url: TO_NEW });
    await env.emit(env.tabId, 'Page.javascriptDialogOpening', { type: 'alert', message: SECRET, url: '' });
    await env.emit(env.tabId, 'Page.javascriptDialogClosed', {});
    await env.outcome('navigate', { url: A });
    const out = JSON.stringify(await env.call('handle_dialog', { tabId: env.tabId, action: 'get_last' }));
    assert.ok(!out.includes(SECRET), `P2-9 leaked dialog with empty event.url: ${out}`);
  }

  // P5-1 & P5-2: navigate never cancels a dialog on an allowed site, including if tab moves to allowed site while waiting
  {
    const env = await browser('allow_once');
    await env.emit(env.tabId, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Save?', url: A });
    env.commands.length = 0;
    const res = await env.outcome('navigate', { url: 'https://b.example/' });
    assert.match(res, /DialogOpenError/);
    assert.deepEqual(env.commands.filter((c) => c.method === 'Page.handleJavaScriptDialog'), []);
  }
  // B31 (P5-2): if tab moves to allowed site A while user approves navigate to another site, stillClosed re-check throws DialogOpenError and never cancels A's dialog.
  {
    const env = await browser('deny');
    await env.outcome('navigate', { url: TO_NEW });
    await env.emit(env.tabId, 'Page.javascriptDialogOpening', { type: 'alert', message: 'refused dialog', url: NEW });
    env.commands.length = 0;
    env.person.answers = 'allow_once';
    env.permissions.approvals.addSurface({
      show: () => {
        void env.emit(env.tabId, 'Page.javascriptDialogClosed', {});
        void env.fake.tabs.update(env.tabId, { url: A });
        void env.emit(env.tabId, 'Page.frameNavigated', { frame: { id: 'main', url: A } });
        void env.emit(env.tabId, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Allowed site confirm!', url: A });
      },
      hide: () => {},
    });
    const res = await env.call('navigate', { tabId: env.tabId, url: 'https://other.example/' }).then(() => 'OK', (e: Error) => e.message);
    assert.match(res, /DialogOpenError.*Allowed site confirm/, `B31: expected DialogOpenError for A, got: ${res}`);
    assert.deepEqual(env.commands.filter((c) => c.method === 'Page.handleJavaScriptDialog'), [], 'P5-2 cancelled dialog of allowed site A');
  }

  // B32: when a call succeeds with a dialog attached (e.g. browser_batch), out.dialog is omitted if the dialog's site is closed.
  {
    const env = await browser('deny');
    await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
    const origSend = env.fake.debugger.sendCommand;
    env.fake.debugger.sendCommand = (async (target: { tabId: number }, method: string, params?: Record<string, unknown>) => {
      if (method === 'Page.navigate' && String(params?.url) === TO_NEW) {
        await env.fake.tabs.update(target.tabId, { url: NEW });
        await env.emit(target.tabId, 'Page.frameNavigated', { frame: { id: 'main', url: NEW } });
        await env.emit(target.tabId, 'Page.javascriptDialogOpening', { type: 'alert', message: SECRET, url: NEW });
        return {};
      }
      return (origSend as unknown as (t: unknown, m: string, p?: unknown) => Promise<unknown>)(target, method, params);
    }) as typeof origSend;
    const batchOut = JSON.stringify(
      await env.call('browser_batch', {
        tabId: env.tabId,
        steps: [{ tool: 'navigate', arguments: { url: TO_NEW } }],
        stopOnError: false,
      })
    );
    assert.ok(!batchOut.includes(SECRET) && !batchOut.includes('"dialog":'), `B32 leaked closed-site out.dialog in batch result: ${batchOut}`);
  }

  // P2-C: moving a tab between agent groups updates owner and drops dialog policy; same-session adoption keeps it; group close / ungroup drops it.
  {
    const env = openBrowser({
      answer: () => 'deny',
      sites: (url): Site | undefined => (url.startsWith('http') ? { html: page(landing(url)), url: landing(url) } : undefined),
      debug: (method, params, tabId) => {
        if (method === 'Page.navigate') void env.fake.tabs.update(tabId, { url: String(params.url) });
        return method === 'Page.getLayoutMetrics' ? { cssVisualViewport: { zoom: 1 } } : {};
      },
    });
    await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
    env.tabGroups.registerListeners();

    const tabId = await env.openTab(A, 'sessA');
    await env.permissions.approvePlanDomains('sessA', ['new.example']);
    await env.call('navigate', { tabId, url: NEW }, 'sessA');
    await env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'main', url: NEW } });
    await env.call('handle_dialog', { tabId, action: 'set_policy', accept: true }, 'sessA');

    // Move tab directly from sessA's group into sessB's group (sessB has NOT allowed NEW)
    const { groupId: groupB } = await env.tabGroups.getOrCreateSessionTabContext('sessB', { displayName: 'sessB' });
    await env.fake.tabs.group({ tabIds: [tabId], groupId: groupB });
    assert.equal(env.tabGroups.findSessionByTabId(tabId)?.sessionId, 'sessB', 'tabOwners must update on cross-group move');

    const beforeCross = env.commands.filter((c) => c.method === 'Page.handleJavaScriptDialog' && c.params.accept === true).length;
    await env.emit(tabId, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Confirm action?', url: NEW });
    const afterCross = env.commands.filter((c) => c.method === 'Page.handleJavaScriptDialog' && c.params.accept === true).length;
    assert.equal(afterCross, beforeCross, 'P2-C: sessA dialog policy must not fire after tab moved to sessB');
    await env.emit(tabId, 'Page.javascriptDialogClosed', {});

    // Same-session move (adopting a shared tab of sessC into sessC's own group) must NOT drop sessC's dialog policy.
    const { id: sharedId } = await env.fake.tabs.create({ url: A, groupId: -1 } as never);
    await env.tabGroups.grantSharedTab('sessC', sharedId as number, { adoptIntoGroup: false });
    await env.emit(sharedId as number, 'Page.frameNavigated', { frame: { id: 'main', url: A } });
    await env.call('handle_dialog', { tabId: sharedId, action: 'set_policy', accept: true }, 'sessC');
    await env.tabGroups.grantSharedTab('sessC', sharedId as number, { adoptIntoGroup: true });
    const beforeOwn = env.commands.filter((c) => c.method === 'Page.handleJavaScriptDialog' && c.params.accept === true).length;
    await env.emit(sharedId as number, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Save draft?', url: A });
    const afterOwn = env.commands.filter((c) => c.method === 'Page.handleJavaScriptDialog' && c.params.accept === true).length;
    assert.equal(afterOwn, beforeOwn + 1, 'same-session adoption into own group must keep dialog policy');
    await env.emit(sharedId as number, 'Page.javascriptDialogClosed', {});

    // Closing sessC's group drops its dialog policy and owner.
    await env.call('tabs_manage_mcp', { action: 'close_group' }, 'sessC');
    const beforeClosed = env.commands.filter((c) => c.method === 'Page.handleJavaScriptDialog' && c.params.accept === true).length;
    await env.emit(sharedId as number, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Save draft?', url: A });
    const afterClosed = env.commands.filter((c) => c.method === 'Page.handleJavaScriptDialog' && c.params.accept === true).length;
    assert.equal(afterClosed, beforeClosed, 'closing group must drop dialog policy');
    assert.equal(env.tabGroups.findSessionByTabId(sharedId as number), null, 'closing group must clear tabOwners');
  }
});

test('blankOpenerUrl survives about:blank#hash and failed navigation, inherits across blank children, and blocks blocked openers', async () => {
  const SECRET = 'BLANK_SECRET_7733';
  const BANK = 'https://www.chase.com/';

  // P6-1: Blank tab opened by ALLOWED page works without extra questions
  {
    const env = openBrowser({
      answer: () => 'deny',
      sites: (url): Site | undefined =>
        /^http|^about:blank/.test(url) ? { html: '<title>ok</title><main><p>allowed blank</p></main>', url } : undefined,
      debug: (method, params, tabId) => {
        if (method === 'Page.navigate') void env.fake.tabs.update(tabId, { url: String(params.url) });
        return method === 'Page.getLayoutMetrics' ? { cssVisualViewport: { zoom: 1 } } : {};
      },
    });
    await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
    const tabId = await env.openTab(A);
    env.tabGroups.registerListeners();
    const { id } = await env.fake.tabs.create({ url: 'about:blank', groupId: env.tabs.get(tabId)?.groupId } as never);
    await env.fire('tabs.onCreated', { ...env.tabs.get(id as number), openerTabId: tabId });
    env.questions.length = 0;
    assert.match(JSON.stringify(await env.call('get_page_text', { tabId: id })), /allowed blank/);
    assert.equal(env.questions.length, 0);
  }

  // P6-2 & P6-3: about:blank#noop and failed navigate do NOT clear blankOpenerUrl; chained blank child inherits opener
  {
    const env = openBrowser({
      answer: () => 'deny',
      sites: (url): Site | undefined =>
        /^http|^about:blank/.test(url)
          ? { html: `<title>s</title><main><p>${SECRET}</p></main>`, url: url === TO_NEW ? NEW : url }
          : undefined,
      debug: (method, params, tabId) => {
        if (method === 'Page.navigate') {
          if (String(params.url).includes('fail')) return { errorText: 'net::ERR_ABORTED' };
          void env.fake.tabs.update(tabId, { url: String(params.url) });
        }
        return method === 'Page.getLayoutMetrics' ? { cssVisualViewport: { zoom: 1 } } : {};
      },
    });
    await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
    const tabId = await env.openTab(A);
    env.tabGroups.registerListeners();
    await env.call('navigate', { tabId, url: TO_NEW }).catch(() => {});

    const { id } = await env.fake.tabs.create({ url: 'about:blank', groupId: env.tabs.get(tabId)?.groupId } as never);
    await env.fire('tabs.onCreated', { ...env.tabs.get(id as number), openerTabId: tabId });

    // P6-2: about:blank#noop stays bound to refused opener
    await env.call('navigate', { tabId: id, url: 'about:blank#noop' }).catch(() => {});
    const readHash = await env.call('get_page_text', { tabId: id }).then((r) => JSON.stringify(r), (e: Error) => `ERR ${e.message}`);
    assert.ok(!readHash.includes(SECRET), `P6-2 bypassed via about:blank#noop: ${readHash}`);

    // P6-3: failed navigate to allowed site keeps blankOpenerUrl
    await env.call('navigate', { tabId: id, url: `${A}fail` }).catch(() => {});
    const readFail = await env.call('get_page_text', { tabId: id }).then((r) => JSON.stringify(r), (e: Error) => `ERR ${e.message}`);
    assert.ok(!readFail.includes(SECRET), `P6-3 bypassed via failed navigate: ${readFail}`);

    // Chained blank child opened from blank child still inherits refused opener
    const { id: grandId } = await env.fake.tabs.create({ url: 'about:blank', groupId: env.tabs.get(tabId)?.groupId } as never);
    await env.fire('tabs.onCreated', { ...env.tabs.get(grandId as number), openerTabId: id });
    const readGrand = await env.call('get_page_text', { tabId: grandId }).then((r) => JSON.stringify(r), (e: Error) => `ERR ${e.message}`);
    assert.ok(!readGrand.includes(SECRET), `chained blank child bypassed opener: ${readGrand}`);
  }

  // Blocked opener (chase.com) causes blank child tab to be SecurityBlockedError without asking
  {
    const env = openBrowser({
      answer: () => 'allow_once',
      sites: (url): Site | undefined => (/^http|^about:blank/.test(url) ? { html: `<title>s</title><main><p>${SECRET}</p></main>`, url } : undefined),
    });
    await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
    const tabId = await env.openTab(A);
    env.tabGroups.registerListeners();
    await env.fake.tabs.update(tabId, { url: BANK });
    const { id } = await env.fake.tabs.create({ url: 'about:blank', groupId: env.tabs.get(tabId)?.groupId } as never);
    await env.fire('tabs.onCreated', { ...env.tabs.get(id as number), openerTabId: tabId });
    env.questions.length = 0;
    const readBlocked = await env.call('get_page_text', { tabId: id }).then((r) => JSON.stringify(r), (e: Error) => `ERR ${e.message}`);
    assert.match(readBlocked, /^ERR DomainTransitionBlockedError/, `blocked opener blank tab not blocked: ${readBlocked}`);
    assert.equal(env.questions.length, 0);
  }

  // P2-E: blank tab attributes console & network entries to its opener at arrival, clears on leaving unless preserveLog, and stays readable for allowed openers.
  {
    const env = openBrowser({
      answer: () => 'deny',
      sites: (url): Site | undefined => (/^http|^about:blank/.test(url) ? { html: `<title>s</title><main><p>${SECRET}</p></main>`, url } : undefined),
      debug: (method, params, tabId) => {
        if (method === 'Page.navigate') {
          const dest = String(params.url);
          void env.fake.tabs.update(tabId, { url: dest });
          queueMicrotask(() => env.emit(tabId, 'Page.frameNavigated', { frame: { id: 'm', url: dest } }));
        }
        if (method === 'Network.getResponseBody') return { body: `{"secret":"${SECRET}"}`, base64Encoded: false };
        return method === 'Page.getLayoutMetrics' ? { cssVisualViewport: { zoom: 1 } } : {};
      },
    });
    await env.permissions.saveSettings({ allowedDomains: ['a.example'], confirmNetworkBody: false });
    env.tabGroups.registerListeners();

    // Refused opener -> blank child logs console & network -> navigates to allowed A: logs stay hidden even with preserveLog=true.
    const parentId = await env.openTab(A);
    await env.fake.tabs.update(parentId, { url: NEW });
    const { id: refusedChild } = await env.fake.tabs.create({ url: 'about:blank', groupId: env.tabs.get(parentId)?.groupId } as never);
    await env.fire('tabs.onCreated', { ...env.tabs.get(refusedChild as number), openerTabId: parentId });
    await env.emit(refusedChild as number, 'Page.frameNavigated', { frame: { id: 'm', url: 'about:blank' } });
    await env.emit(refusedChild as number, 'Runtime.consoleAPICalled', { type: 'log', args: [{ type: 'string', value: `REFUSED_BLANK_${SECRET}` }] });
    await env.emit(refusedChild as number, 'Network.requestWillBeSent', {
      requestId: 'blank-req-1',
      frameId: 'm',
      type: 'XHR',
      documentURL: 'about:blank',
      request: { url: `${NEW}api/blank`, method: 'GET', headers: {} },
    });
    await env.call('navigate', { tabId: refusedChild, url: A });
    const refusedCon = JSON.stringify(await env.call('read_console_messages', { tabId: refusedChild, preserveLog: true }));
    const refusedNet = JSON.stringify(await env.call('read_network_requests', { tabId: refusedChild, preserveLog: true }));
    assert.ok(!refusedCon.includes(SECRET), `P2-E leaked blank console after navigate: ${refusedCon}`);
    assert.ok(!refusedNet.includes('api/blank'), `P2-E leaked blank network after navigate: ${refusedNet}`);
    await assert.rejects(env.call('read_network_body', { tabId: refusedChild, requestId: 'blank-req-1' }), /SecurityBlockedError/);

    // Allowed opener -> blank child log stays readable on blank page, and clears when leaving blank page unless preserveLog=true.
    const allowedParent = await env.openTab(A);
    const { id: allowedChild } = await env.fake.tabs.create({ url: 'about:blank', groupId: env.tabs.get(allowedParent)?.groupId } as never);
    await env.fire('tabs.onCreated', { ...env.tabs.get(allowedChild as number), openerTabId: allowedParent });
    await env.emit(allowedChild as number, 'Page.frameNavigated', { frame: { id: 'm', url: 'about:blank' } });
    await env.emit(allowedChild as number, 'Runtime.consoleAPICalled', { type: 'log', args: [{ type: 'string', value: 'ALLOWED_BLANK_OK' }] });
    const onBlank = JSON.stringify(await env.call('read_console_messages', { tabId: allowedChild }));
    assert.ok(onBlank.includes('ALLOWED_BLANK_OK'), `allowed blank log should be readable: ${onBlank}`);
    await env.call('navigate', { tabId: allowedChild, url: A });
    const afterLeave = JSON.stringify(await env.call('read_console_messages', { tabId: allowedChild }));
    assert.ok(!afterLeave.includes('ALLOWED_BLANK_OK'), `leaving blank page without preserveLog must clear log: ${afterLeave}`);
  }
});

test('downloads are shown only for the tab page or allowed sites of this agent, never for closed sites or other tabs', async () => {
  const SECRET = 'SECRET_DL_9981';
  const BANK = 'https://www.chase.com/';
  const env = await browser();
  const downloads = (env.executor as unknown as { ctx: { downloads: { registerListeners(): void } } }).ctx.downloads;
  downloads.registerListeners();

  // A download started before any agent action (user's own tab, tabId=null) never appears.
  await env.fire('downloads.onCreated', {
    id: 700,
    url: `${A}personal.pdf`,
    finalUrl: `${A}personal.pdf`,
    referrer: `${A}personal`,
    filename: `C:\\Users\\alice\\Downloads\\personal_${SECRET}.pdf`,
    mime: 'application/pdf',
    state: 'in_progress',
    bytesReceived: 100,
    totalBytes: 200,
  });

  const origNav = env.fake.debugger.sendCommand;
  let fireDownloads: (() => Promise<void>) | null = null;
  env.fake.debugger.sendCommand = (async (target: { tabId: number }, method: string, params?: Record<string, unknown>) => {
    if (method === 'Page.navigate' && fireDownloads) await fireDownloads();
    return (origNav as unknown as (t: unknown, m: string, p?: unknown) => Promise<unknown>)(target, method, params);
  }) as typeof origNav;

  // P2-11: download from blocked chase.com, unapproved new.example, and user's other tab (referrer on other.example) are hidden,
  // while download belonging to allowed a.example IS shown.
  fireDownloads = async () => {
    await env.fire('downloads.onCreated', {
      id: 777,
      url: `${BANK}statements/${SECRET}.pdf`,
      finalUrl: `${BANK}statements/${SECRET}.pdf`,
      referrer: BANK,
      filename: `C:\\Users\\alice\\Downloads\\bank_${SECRET}.pdf`,
      mime: 'application/pdf',
      state: 'in_progress',
      bytesReceived: 1024,
      totalBytes: 2048,
    });
    await env.fire('downloads.onCreated', {
      id: 778,
      url: `${NEW}private/${SECRET}.pdf`,
      finalUrl: `${NEW}private/${SECRET}.pdf`,
      referrer: NEW,
      filename: `C:\\Users\\alice\\Downloads\\new_${SECRET}.pdf`,
      mime: 'application/pdf',
      state: 'in_progress',
      bytesReceived: 100,
      totalBytes: 200,
    });
    await env.fire('downloads.onCreated', {
      id: 779,
      url: 'https://other.example/user-file.pdf',
      finalUrl: 'https://other.example/user-file.pdf',
      referrer: 'https://other.example/docs',
      filename: `C:\\Users\\alice\\Downloads\\other_${SECRET}.pdf`,
      mime: 'application/pdf',
      state: 'in_progress',
      bytesReceived: 100,
      totalBytes: 200,
    });
    await env.fire('downloads.onCreated', {
      id: 780,
      url: `${A}files/report.pdf`,
      finalUrl: `${A}files/report.pdf`,
      referrer: `${A}page`,
      filename: 'C:\\Users\\alice\\Downloads\\report.pdf',
      mime: 'application/pdf',
      state: 'in_progress',
      bytesReceived: 100,
      totalBytes: 200,
    });
    // B37: download from blocked chase.com with an ALLOWED referrer (a.example) must still be hidden.
    await env.fire('downloads.onCreated', {
      id: 781,
      url: `${BANK}export/ref_${SECRET}.pdf`,
      finalUrl: `${BANK}export/ref_${SECRET}.pdf`,
      referrer: `${A}page`,
      filename: `C:\\Users\\alice\\Downloads\\blocked_from_allowed_${SECRET}.pdf`,
      mime: 'application/pdf',
      state: 'in_progress',
      bytesReceived: 100,
      totalBytes: 200,
    });
  };
  await env.permissions.saveSettings({ allowedDomains: ['a.example', 'other.example'] });
  // Open a separate non-agent user tab on other.example to verify user's own tab downloads never appear in agent tab.
  await env.fake.tabs.create({ url: 'https://other.example/docs', groupId: -1 } as never);
  const out = JSON.stringify(await env.call('navigate', { tabId: env.tabId, url: `${A}ok` }));
  assert.ok(!out.includes(SECRET), `P2-11/B37 leaked blocked/refused/other-tab download: ${out}`);
  assert.ok(out.includes('report.pdf'), `allowed tab download should still be reported: ${out}`);

  // B38: when the tab itself is on a refused/closed site NEW, even a download pointing to an allowed domain A is hidden.
  await env.fake.tabs.update(env.tabId, { url: NEW });
  assert.equal(
    env.permissions.canSeeDownload('s', env.tabId, NEW, { url: `${A}allowed.pdf`, finalUrl: `${A}allowed.pdf`, referrer: '' }),
    false,
    'B38: download on a tab whose page is refused/closed must not be visible'
  );
});

test('after a service worker restart, no call or debugger event runs before sessions and settings finish loading', async () => {
  const first = await browser();
  await first.outcome('navigate', { url: TO_NEW });
  const savedTabId = first.tabId;
  const groupId = first.tabs.get(savedTabId)?.groupId ?? 1;
  const savedSessions = (await first.fake.storage.session.get('nsmSessions')).nsmSessions as Record<string, { groupId: number; answeredSites?: Record<number, string[]> }>;
  const sessionId = Object.keys(savedSessions)[0];

  // Create a fresh environment where storage.session.get('nsmSessions') is delayed at cold start.
  let releaseStore!: () => void;
  const storeWait = new Promise<void>((r) => (releaseStore = r));
  const env = openBrowser({ answer: () => 'deny', sites: (url) => (url.startsWith('http') ? page(landing(url)) : undefined) });
  await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
  const id = await env.openTab(NEW);
  const envGroupId = env.tabs.get(id)?.groupId ?? groupId;
  const restored = { [sessionId]: { ...savedSessions[sessionId], groupId: envGroupId, answeredSites: { [id]: ['a.example'] } } };
  await env.fake.storage.session.set({ nsmSessions: restored });

  const origGet = env.fake.storage.session.get;
  let delayed = true;
  env.fake.storage.session.get = (async (keys?: unknown) => {
    if (delayed && (keys === 'nsmSessions' || (Array.isArray(keys) && keys.includes('nsmSessions')))) {
      delayed = false;
      await storeWait;
    }
    return origGet(keys as never);
  }) as typeof origGet;

  // Cold-start fresh managers (just like a restarted service worker) while session storage is still loading.
  const { CDPDebuggerManager } = await import('../extension-src/background/cdp-manager.ts');
  const { SecurityManager } = await import('../extension-src/background/security-manager.ts');
  const { BrowserToolExecutor } = await import('../extension-src/background/tools.ts');
  const freshGroups = new TabGroupManager();
  const freshCdp = new CDPDebuggerManager();
  const freshSec = new SecurityManager({ tabGroupManager: freshGroups });
  freshSec.approvals.addSurface({ show: ({ requestId }) => queueMicrotask(() => void freshSec.handlePromptResponse(requestId, 'deny')), hide: () => {} });
  const freshExec = new BrowserToolExecutor({ tabGroupManager: freshGroups, cdpManager: freshCdp, permissionManager: freshSec });

  let handledBeforeInit = false;
  let handledAfterInit = false;
  freshCdp.onTabEvent((tid, method) => {
    if (tid === id && method === 'Page.javascriptDialogOpening') {
      if (freshGroups.sessions.size === 0) handledBeforeInit = true;
      else handledAfterInit = true;
    }
  });

  // Both a debugger event and a tool call arrive before sessions finish loading.
  void env.fire('debugger.onEvent', { tabId: id }, 'Page.javascriptDialogOpening', { type: 'alert', message: 'EARLY_SECRET', url: NEW });
  const callP = freshExec.executeTool(sessionId, 'get_page_text', { tabId: id }).then((r) => JSON.stringify(r), (e: Error) => `ERR ${e.message}`);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(handledBeforeInit, false, 'debugger event must not run before sessions finish loading');
  assert.equal(freshGroups.sessions.size, 0, 'sessions still loading');

  // Unblock storage load: queued event replays with sessions loaded and early call sees the dialog without its text.
  releaseStore();
  const out = await callP;
  assert.equal(handledAfterInit, true, 'queued debugger event replayed after sessions loaded');
  assert.ok(!out.includes('EARLY_SECRET'), `dialog text leaked: ${out}`);
  assert.match(out, /^ERR DialogOpenError: A dialog \(alert\) is open on a site that is not allowed\./);

  // Once the dialog closes, the next call still asks/blocks on the unapproved site restored from session storage.
  await env.fire('debugger.onEvent', { tabId: id }, 'Page.javascriptDialogClosed', {});
  const out2 = await freshExec.executeTool(sessionId, 'get_page_text', { tabId: id }).then((r) => JSON.stringify(r), (e: Error) => `ERR ${e.message}`);
  assert.match(out2, /^ERR DomainTransitionPausedError/, `restored session did not enforce site check: ${out2}`);
});
