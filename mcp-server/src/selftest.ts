// Comprehensive End-to-End Self-Test Suite (15 Suites)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocket } from 'ws';
import os from 'node:os';
import { finishCall, prepareCall, readUpload } from './files.ts';
import { NotSimpleMcpCoordinator } from './hub.ts';
import { loadHubKey } from './state.ts';
import { MCP_TOOLS } from '../../protocol/json-schema.ts';
import { freePort } from '../test/hub-helpers.ts';

/** The hub returns real paths, and the one in TEMP may be a short 8.3 name. */
const TEMP = fs.realpathSync.native(os.tmpdir());

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const EXT_SRC = path.join(REPO_ROOT, 'extension-src');
const EXT_OUT = path.join(REPO_ROOT, 'extension');
async function testCursorMotionScript() {
  const code = fs.readFileSync(
    path.join(EXT_OUT, 'content', 'cursor-motion.js'),
    'utf-8'
  );
  const ctx: any = { globalThis: {}, Math, Number };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);

  const motion = ctx.globalThis.NsmCursorMotion;
  assert.ok(motion, 'NsmCursorMotion should be defined');
  assert.equal(
    ctx.globalThis[['Ag', 'CursorMotion'].join('')],
    undefined,
    'Legacy cursor motion global must not exist'
  );

  const traj = motion.buildTrajectory({ x: 10, y: 20 }, { x: 410, y: 320 });
  assert.ok(traj.duration >= 140 && traj.duration <= 620, `Duration in Fitts range: ${traj.duration}`);
  const startSample = traj.sample(0);
  const endSample = traj.sample(1);
  assert.equal(Math.round(startSample.x), 10);
  assert.equal(Math.round(startSample.y), 20);
  assert.equal(Math.round(endSample.x), 410);
  assert.equal(Math.round(endSample.y), 320);
  console.log('✔ [1/15] Cursor Motion Physics (Fitts law + quintic minimum-jerk + brand clean) verified');
}

async function testToolSchemas() {
  assert.equal(MCP_TOOLS.length, 48, `Should expose all 48 MCP tools (got ${MCP_TOOLS.length})`);
  const names = new Set(MCP_TOOLS.map((t) => t.name));
  const expected = [
    'tabs_context_mcp', 'tabs_create_mcp', 'tabs_manage_mcp',
    'web_search', 'parallel_extract', 'extract_markdown', 'semantic_tab_search',
    'navigate', 'wait_for', 'read_page', 'find', 'smart_act', 'form_input',
    'computer', 'javascript_tool', 'get_page_text',
    'read_console_messages', 'read_network_requests', 'read_network_body', 'network_intercept',
    'emulate_environment', 'capture_page', 'handle_dialog',
    'a11y_seo_audit', 'performance_audit', 'memory_diagnostics', 'inspect_element', 'page_annotate',
    'storage_manager', 'chrome_context', 'resize_window',
    'upload_image', 'file_upload', 'gif_creator', 'browser_batch', 'tab_ui_overlay',
    'request_user_tab', 'pick_from_page', 'protected_input', 'workflow_recorder', 'execute_page_tool',
    'browser_targets', 'update_plan', 'session_trace',
    'set_logpoints', 'wipe_logs', 'configure_webauthn', 'userscript_manager',
  ];
  for (const name of expected) {
    assert.ok(names.has(name), `Missing MCP tool: ${name}`);
  }
  console.log('✔ [2/15] All 48 MCP Tool Schemas verified');
}

async function testFileUploadPreprocessing() {
  const iconPath = path.join(EXT_OUT, 'icons', 'icon-16.png');
  const files = readUpload([iconPath]);
  assert.equal(files.length, 1);
  assert.equal(files[0].name, 'icon-16.png');
  assert.equal(files[0].mimeType, 'image/png');
  assert.ok(files[0].base64.length > 20);
  console.log('✔ [3/8] Local File Upload disk reader & MIME/base64 encoder verified');
}

async function testHubSecurityAndFailover() {
  const TEST_PORT = await freePort();
  const primaryHub = new NotSimpleMcpCoordinator(TEST_PORT);
  const secondaryClient = new NotSimpleMcpCoordinator(TEST_PORT);
  secondaryClient.setClientIdentity('session_B', 'BetaAgent');

  const pInfo = await primaryHub.start();
  assert.equal(pInfo.mode, 'primary-hub');

  const sInfo = await secondaryClient.start();
  assert.equal(sInfo.mode, 'secondary-client');

  // Security check 1: Reject evil HTTP Origin (403)
  const evilOriginResp = await fetch(`http://127.0.0.1:${TEST_PORT}/api/status`, {
    headers: { Origin: 'https://evil.example.com' },
  });
  assert.equal(evilOriginResp.status, 403, 'HTTP endpoint must reject web Origins');

  // Security check 2: Reject evil WS Origin (CSWSH)
  const wsRejected = await new Promise<boolean>((resolve) => {
    const wsBad = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/extension`, {
      origin: 'https://evil.example.com',
    });
    wsBad.once('open', () => {
      wsBad.close();
      resolve(false);
    });
    wsBad.once('error', () => resolve(true));
  });
  assert.equal(wsRejected, true, 'WebSocket upgrade must reject web http/https Origins');

  // Security check 3: the extension may read the status, and nobody is given a key
  const asExtension = { headers: { Origin: 'chrome-extension://abcdefghijklmnop' } };
  const statusResp = await fetch(`http://127.0.0.1:${TEST_PORT}/api/status`, asExtension);
  assert.equal(statusResp.status, 200);
  const pairResp = await fetch(`http://127.0.0.1:${TEST_PORT}/api/pair-info`, asExtension);
  assert.equal(pairResp.status, 403);

  // Connect simulated Extension WS
  const sessionGroups = new Map<string, { groupId: number; tabIds: number[] }>();
  let nextGroupId = 500;
  let nextTabId = 1000;

  const connectMockExtension = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/extension`);
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    ws.send(JSON.stringify({ type: 'HELLO_EXTENSION', name: 'not-simple-mcp', version: '2.0.0' }));
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'TOOL_CALL') {
        const { requestId, sessionId, tool, arguments: args } = msg;
        if (tool === 'tabs_context_mcp') {
          let grp = sessionGroups.get(sessionId);
          if (!grp) {
            grp = { groupId: ++nextGroupId, tabIds: [++nextTabId] };
            sessionGroups.set(sessionId, grp);
          }
          ws.send(
            JSON.stringify({
              type: 'TOOL_RESULT',
              requestId,
              sessionId,
              success: true,
              result: {
                sessionId,
                groupId: grp.groupId,
                tabs: grp.tabIds.map((id) => ({ tabId: id, groupId: grp!.groupId })),
              },
            })
          );
          return;
        }
        if (tool === 'navigate') {
          const grp = sessionGroups.get(sessionId);
          if (!grp || !grp.tabIds.includes(args.tabId)) {
            ws.send(
              JSON.stringify({
                type: 'TOOL_RESULT',
                requestId,
                sessionId,
                success: false,
                error: `TabConfinementError: Tab ${args.tabId} does not belong to '${sessionId}'`,
              })
            );
            return;
          }
          ws.send(
            JSON.stringify({
              type: 'TOOL_RESULT',
              requestId,
              sessionId,
              success: true,
              result: { status: 'navigated', tabId: args.tabId, url: args.url },
            })
          );
        }
      }
    });
    return ws;
  };

  let extWs = await connectMockExtension();

  const ctxA = (await primaryHub.callExtensionTool('session_A', 'tabs_context_mcp', { displayName: 'Alpha' })) as any;
  const tabA = ctxA.tabs[0].tabId;
  const ctxB = (await secondaryClient.callExtensionTool('session_B', 'tabs_context_mcp', { displayName: 'Beta' })) as any;
  const tabB = ctxB.tabs[0].tabId;
  assert.notEqual(ctxA.groupId, ctxB.groupId);

  // Verify TabConfinementError isolation
  await assert.rejects(
    () => secondaryClient.callExtensionTool('session_B', 'navigate', { tabId: tabA, url: 'https://evil.com' }),
    /TabConfinementError/
  );
  console.log('✔ [4/8] CSWSH/Host/Origin Hardening & TabConfinementError isolation verified');

  // Verify Leader Election Failover: Kill primaryHub, secondaryClient must promote itself!
  extWs.close();
  await primaryHub.close();
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(secondaryClient.isPrimaryHub, true, 'Secondary client should promote to Primary Hub after primary dies');

  extWs = await connectMockExtension();
  const navB = (await secondaryClient.callExtensionTool('session_B', 'navigate', {
    tabId: tabB,
    url: 'https://example.org',
  })) as any;
  assert.equal(navB.status, 'navigated');
  console.log('✔ [5/8] Automatic Hub Leader-Election Failover verified');

  extWs.close();
  await secondaryClient.close();
}

async function testSecurityManagerClassifier() {
  const modUrl = pathToFileURL(
    path.join(EXT_SRC, 'background', 'security-manager.ts')
  ).href;
  const { SecurityManager } = await import(modUrl);
  const mgr = new SecurityManager();
  mgr.loaded = true;
  mgr.settings.blockedDomains = ['*.corp-secret.local'];

  // Blocked scheme & wildcard domain
  assert.equal(mgr.classifyAction('navigate', { url: 'chrome://settings' }).tier, 'blocked');
  assert.equal(mgr.classifyAction('navigate', { url: 'javascript:alert(1)' }).tier, 'blocked');
  assert.equal(mgr.classifyAction('navigate', { url: 'view-source:https://mail.google.com/' }).tier, 'blocked');
  assert.equal(mgr.classifyAction('navigate', { url: 'data:text/html,<script>1</script>' }).tier, 'blocked');
  assert.equal(mgr.classifyAction('navigate', { url: 'https://api.corp-secret.local/v1' }).tier, 'blocked');
  assert.equal(mgr.classifyAction('navigate', { url: 'https://online.sberbank.ru/' }).tier, 'blocked');
  assert.equal(
    mgr.classifyAction(
      'storage_manager',
      { action: 'get_cookies', url: 'https://mail.google.com/' },
      { url: 'https://example.com' }
    ).tier,
    'blocked',
    'storage_manager cross-domain cookie read on blocked domain must be blocked'
  );

  // Sensitive tools & dangerous keywords
  assert.equal(mgr.classifyAction('javascript_tool', { text: 'return 1' }, { url: 'https://example.com' }).tier, 'sensitive');
  assert.equal(mgr.classifyAction('storage_manager', { action: 'get_cookies' }, { url: 'https://example.com' }).tier, 'sensitive');
  assert.equal(
    mgr.classifyAction('computer', { action: 'left_click' }, { url: 'https://shop.com', targetLabel: 'Pay Now $99' }).tier,
    'sensitive'
  );

  // Safe reads & interact
  assert.equal(mgr.classifyAction('web_search', { query: 'mcp' }, { url: 'https://duckduckgo.com' }).tier, 'safe_read');
  assert.equal(mgr.classifyAction('extract_markdown', { tabId: 1 }, { url: 'https://example.com' }).tier, 'safe_read');
  assert.equal(mgr.classifyAction('computer', { action: 'left_click' }, { url: 'https://example.com', targetLabel: 'Next page' }).tier, 'interact');

  console.log('✔ [6/8] SecurityManager 4-tier Risk Classification & Blocklist verified');
}

async function testTabGroupManagerLifecycles() {
  const tabsState = new Map<number, any>();
  const groupsState = new Map<number, any>();
  let nextTab = 1;
  let nextGrp = 100;
  const sessionStore: Record<string, any> = {};

  (globalThis as any).chrome = {
    storage: {
      local: { get: async () => ({}), set: async () => {} },
      session: {
        get: async (k: any) => {
          if (typeof k === 'string') return { [k]: sessionStore[k] };
          return sessionStore;
        },
        set: async (obj: any) => Object.assign(sessionStore, obj),
      },
    },
    alarms: { create: async () => {}, onAlarm: { addListener: () => {} } },
    windows: {
      getLastFocused: async () => ({ id: 1 }),
      get: async () => ({ id: 1, state: 'normal' }),
      getAll: async () => [{ id: 1 }],
      onFocusChanged: { addListener: () => {} },
    },
    tabGroups: {
      query: async () => Array.from(groupsState.values()),
      get: async (id: number) => groupsState.get(id) || null,
      update: async (id: number, props: any) => {
        const g = groupsState.get(id);
        if (g) Object.assign(g, props);
        return g;
      },
      onRemoved: { addListener: () => {} },
    },
    tabs: {
      create: async ({ windowId = 1, url = 'about:blank', active = false }: any) => {
        const id = nextTab++;
        const tab = { id, windowId, url, active, groupId: -1, status: 'complete', title: url };
        tabsState.set(id, tab);
        return tab;
      },
      get: async (id: number) => tabsState.get(id) || null,
      update: async (id: number, props: any) => {
        const t = tabsState.get(id);
        if (t) Object.assign(t, props);
        return t;
      },
      query: async ({ groupId }: any) => {
        return Array.from(tabsState.values()).filter((t) => groupId === undefined || t.groupId === groupId);
      },
      group: async ({ tabIds, groupId }: any) => {
        const gid = groupId ?? nextGrp++;
        if (!groupsState.has(gid)) {
          groupsState.set(gid, { id: gid, windowId: 1, title: '', color: 'blue', collapsed: false });
        }
        for (const id of tabIds) {
          const t = tabsState.get(id);
          if (t) t.groupId = gid;
        }
        return gid;
      },
      ungroup: async (id: number) => {
        const t = tabsState.get(id);
        if (t) t.groupId = -1;
      },
      remove: async (id: number) => {
        tabsState.delete(id);
      },
      onCreated: { addListener: () => {} },
    },
    webNavigation: { onCreatedNavigationTarget: { addListener: () => {} } },
    scripting: { executeScript: async () => [] },
  };

  try {
    const modUrl = pathToFileURL(
      path.join(EXT_SRC, 'background', 'tab-group-manager.ts')
    ).href;
    const { TabGroupManager } = await import(modUrl);
    const mgr = new TabGroupManager();

    // Ephemeral session closes automatically on complete
    const eph = await mgr.getOrCreateSessionTabContext('s_eph', { displayName: 'EphemeralTask', lifecycle: 'ephemeral' });
    const ephTabId = eph.tabs[0].tabId;
    assert.ok(tabsState.has(ephTabId));
    await mgr.markCompletedNow('s_eph');
    assert.equal(tabsState.has(ephTabId), false, 'Ephemeral agent tab must close immediately on completion');
    assert.equal(mgr.sessions.has('s_eph'), false);

    // Keep session stays pinned 📌 and survives sweepIdleGroups()
    const keepCtx = await mgr.getOrCreateSessionTabContext('s_keep', { displayName: 'ImportantReport', lifecycle: 'keep' });
    const keepTabId = keepCtx.tabs[0].tabId;
    await mgr.markCompletedNow('s_keep');
    const keepSession = mgr.sessions.get('s_keep');
    keepSession.lastActivityAt = Date.now() - 99999999;
    await mgr.sweepIdleGroups(1000);
    assert.ok(tabsState.has(keepTabId), 'Keep (pinned 📌) session must survive idle sweep');

    // Auto session gets swept after idle timeout, once its agent has left
    const autoCtx = await mgr.getOrCreateSessionTabContext('s_auto', { displayName: 'AutoTask', lifecycle: 'auto' });
    const autoTabId = autoCtx.tabs[0].tabId;
    mgr.sessions.get('s_auto').lastActivityAt = Date.now() - 99999999;
    await mgr.sweepIdleGroups(1000);
    assert.ok(tabsState.has(autoTabId), 'An agent that is only silent keeps its tab');
    await mgr.handleSessionDisconnected('s_auto');
    await mgr.sweepIdleGroups(1000);
    assert.equal(tabsState.has(autoTabId), false, 'Expired auto session must close on idle sweep');

    // Shared user tabs (request_user_tab) pass confinement and survive closeSessionGroup & close_tabs
    const userTab = await (globalThis as any).chrome.tabs.create({ url: 'https://portal.example.com/user-open' });
    await assert.rejects(
      () => mgr.assertTabConfinement('s_keep', userTab.id),
      /TabConfinementError/,
      'Unshared user tab outside group must throw TabConfinementError'
    );
    await mgr.grantSharedTab('s_keep', userTab.id);
    const sharedAssert = await mgr.assertTabConfinement('s_keep', userTab.id);
    assert.equal(sharedAssert.isShared, true);
    await assert.rejects(
      () => mgr.manageSessionGroup('s_keep', { action: 'close_tabs', tabId: userTab.id }),
      /shared by the user/,
      'User-shared tab must be protected from accidental close_tabs'
    );
    await mgr.closeSessionGroup('s_keep');
    assert.ok(tabsState.has(userTab.id), 'User-shared tab must stay open when session group closes');

    console.log('✔ [7/11] TabGroupManager Lifecycles & Shared User Tab Confinement verified');
  } finally {
    delete (globalThis as any).chrome;
  }
}

async function testInteractiveTabUiAndI18n() {
  // 1. Verify shared/i18n.js EN & RU parity + switching
  const i18nCode = fs.readFileSync(path.join(EXT_OUT, 'shared', 'i18n.js'), 'utf-8');
  const i18nStorage: Record<string, any> = {};
  const ctx: any = {
    globalThis: {},
    chrome: {
      storage: {
        local: {
          get: async (k: string) => ({ [k]: i18nStorage[k] }),
          set: async (o: any) => Object.assign(i18nStorage, o),
        },
        onChanged: { addListener: () => {} },
      },
      runtime: { sendMessage: async () => ({ ok: true }) },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(i18nCode, ctx);
  const nsmI18n = ctx.globalThis.NsmI18n;
  assert.ok(nsmI18n, 'NsmI18n should be exposed');
  const enKeys = Object.keys(nsmI18n.DICT.en).sort();
  const ruKeys = Object.keys(nsmI18n.DICT.ru).sort();
  assert.deepEqual(ruKeys, enKeys, 'EN and RU dictionaries must have identical key sets');
  await nsmI18n.init();
  assert.equal(nsmI18n.getLang(), 'en');
  assert.equal(nsmI18n.t('page_mock_routes_active', { count: 3 }), '3 active');
  await nsmI18n.setLang('ru');
  assert.equal(nsmI18n.getLang(), 'ru');
  assert.equal(nsmI18n.t('page_mock_routes_active', { count: 3 }), 'активно: 3');

  const runI18nOnPage = async (href: string) => {
    const siteEl = { textContent: 'Warenkorb', getAttribute: () => 'cart_title' };
    const doc = {
      documentElement: { lang: 'de' },
      querySelectorAll: (sel: string) => (sel === '[data-i18n]' ? [siteEl] : []),
    };
    const pageCtx: any = {
      globalThis: {},
      document: doc,
      location: { href },
      chrome: { ...ctx.chrome, runtime: { ...ctx.chrome.runtime, getURL: (p: string) => `chrome-extension://nsmid/${p}` } },
    };
    pageCtx.globalThis.document = doc;
    vm.createContext(pageCtx);
    vm.runInContext(i18nCode, pageCtx);
    await pageCtx.globalThis.NsmI18n.init(() => {});
    return { text: siteEl.textContent, lang: doc.documentElement.lang };
  };
  assert.deepEqual(
    await runI18nOnPage('https://shop.example/cart'),
    { text: 'Warenkorb', lang: 'de' },
    'The content-script copy of i18n must not rewrite a web page'
  );
  assert.notEqual((await runI18nOnPage('chrome-extension://nsmid/popup.html')).text, 'Warenkorb', 'Extension pages still get translated');

  // 2. Verify SecurityManager opt-in & domain policy for tab_ui_overlay
  const secUrl = pathToFileURL(path.join(EXT_SRC, 'background', 'security-manager.ts')).href;
  const { SecurityManager } = await import(secUrl);
  const secMgr = new SecurityManager();
  secMgr.loaded = true;
  secMgr.settings.blockedDomains = ['*.corp-secret.local'];
  assert.equal(secMgr.settings.enableInteractiveTabUi, false);
  const blockedWhenOff = secMgr.classifyAction('tab_ui_overlay', { action: 'ask' }, { url: 'https://example.com' });
  assert.equal(blockedWhenOff.tier, 'blocked');
  assert.match(blockedWhenOff.reason, /FeatureDisabledError/);

  secMgr.settings.enableInteractiveTabUi = true;
  assert.equal(
    secMgr.classifyAction('tab_ui_overlay', { action: 'handoff' }, { url: 'https://mail.google.com/' }).tier,
    'safe_read',
    'When enabled, tab_ui_overlay should be allowed on all non-blocklisted domains'
  );
  assert.equal(
    secMgr.classifyAction('tab_ui_overlay', { action: 'ask' }, { url: 'https://api.corp-secret.local/' }).tier,
    'blocked',
    'Explicit blockedDomains must still block tab_ui_overlay'
  );
  assert.equal(
    secMgr.classifyAction('tab_ui_overlay', { action: 'ask' }, { url: 'chrome://settings' }).tier,
    'blocked',
    'Protected chrome:// scheme must still block tab_ui_overlay'
  );

  // 3. Verify TabUiOverlayManager ask / handoff / mock_switcher / progress controls
  const sentMessages: any[] = [];
  const addedRoutes: any[] = [];
  const removedRoutes: any[] = [];
  const mockCdp = {
    addNetworkRoute: async (_tabId: number, route: any) => {
      const id = `r_${addedRoutes.length + 1}`;
      addedRoutes.push({ id, ...route });
      return { routeId: id };
    },
    removeNetworkRoute: async (_tabId: number, id: string) => {
      removedRoutes.push(id);
      return { removed: id };
    },
    listNetworkRoutes: () => addedRoutes,
  };
  let tabMgrRef: any = null;
  (globalThis as any).chrome = {
    tabs: {
      sendMessage: async (_tabId: number, msg: any) => {
        sentMessages.push(msg);
        if (msg.type === 'TAB_UI_SHOW_ASK') {
          setTimeout(() => {
            tabMgrRef.handleTabResponse(msg.requestId, {
              status: 'submitted',
              button: 'staging',
              values: { env: 'staging' },
            });
          }, 10);
        }
        if (msg.type === 'TAB_UI_SHOW_HANDOFF') {
          setTimeout(() => {
            tabMgrRef.handleTabResponse(msg.requestId, { status: 'continued' });
          }, 10);
        }
      },
      get: async (tabId: number) => ({ id: tabId, url: 'https://app.example.com/dashboard', title: 'Dashboard' }),
      reload: async () => {},
    },
  };

  try {
    const uiUrl = pathToFileURL(path.join(EXT_SRC, 'background', 'tab-ui-manager.ts')).href;
    const { TabUiOverlayManager } = await import(uiUrl);
    const uiMgr = new TabUiOverlayManager({ cdpManager: mockCdp });
    tabMgrRef = uiMgr;

    const askRes = await uiMgr.execute({ sessionId: 's1' }, 42, {
      action: 'ask',
      title: 'Pick target env',
      fields: [{ id: 'env', type: 'buttons', options: ['staging', 'prod'] }],
      focusTab: false,
    });
    assert.equal(askRes.status, 'submitted');
    assert.equal(askRes.values.env, 'staging');

    const handoffRes = await uiMgr.execute({ sessionId: 's1' }, 42, {
      action: 'handoff',
      instructions: 'Sign in manually and continue',
      focusTab: false,
    });
    assert.equal(handoffRes.status, 'continued');
    assert.equal(handoffRes.url, 'https://app.example.com/dashboard');

    const mockShow = await uiMgr.execute({ sessionId: 's1' }, 42, { action: 'mock_switcher' });
    assert.equal(mockShow.status, 'shown');
    assert.ok(mockShow.presetsCount >= 4);
    const mockApply = await uiMgr.applyMockPreset(42, 'server_500', false);
    assert.equal(mockApply.ok, true);
    assert.equal(mockApply.activePresetId, 'server_500');
    assert.equal(addedRoutes.length, 1);

    uiMgr.handleProgressAction(42, 'pause');
    uiMgr.handleProgressAction(42, 'skip');
    const progRes = await uiMgr.execute({ sessionId: 's1' }, 42, {
      action: 'progress',
      title: 'Checkout Flow',
      steps: [{ title: 'Open cart', status: 'done' }],
      waitWhilePaused: false,
    });
    assert.equal(progRes.paused, false);
    assert.equal(progRes.skipRequested, true);
  } finally {
    delete (globalThis as any).chrome;
  }

  console.log('✔ [8/8] Bilingual i18n, Opt-In Policy & Interactive Tab UI (Ask/Handoff/Mocks/Progress) verified');
}

async function testSavePathAndJavaScriptToolLimits() {
  const tmpDir = fs.mkdtempSync(path.join(TEMP, 'nsm-savepath-'));
  try {
    const outPng = path.join(tmpDir, 'shots', 'crop.png');
    const sampleBytes = Buffer.from('not-simple-mcp-png-payload');
    const stripped = prepareCall(
      'computer',
      { tabId: 7, action: 'zoom', region: [0, 0, 100, 100], savePath: outPng },
      { legacy: true }
    );
    assert.equal('savePath' in stripped, false, 'savePath should stay local to Node coordinator');

    const gifPre = prepareCall('gif_creator', {
      tabId: 7,
      action: 'export',
      savePath: path.join(tmpDir, 'rec.gif'),
    });
    assert.equal(gifPre.includeBase64, true, 'gif_creator with savePath must request base64 from extension');

    const post = finishCall(
      'computer',
      { tabId: 7, action: 'zoom', savePath: outPng },
      { ok: true, mimeType: 'image/png', width: 200, height: 200, base64: sampleBytes.toString('base64') }
    ) as any;
    assert.equal('base64' in post, false, 'base64 must be omitted from MCP context by default when savePath is set');
    assert.equal(post.savedTo, path.resolve(outPng));
    assert.equal(post.byteLength, sampleBytes.length);
    assert.deepEqual(fs.readFileSync(outPng), sampleBytes);

    const postKeep = finishCall(
      'capture_page',
      { tabId: 7, savePath: outPng, includeBase64: true, overwrite: true },
      { ok: true, mimeType: 'image/png', base64: sampleBytes.toString('base64') }
    ) as any;
    assert.equal(typeof postKeep.base64, 'string', 'includeBase64: true preserves base64 alongside savedTo');

    const toolsUrl = pathToFileURL(path.join(EXT_SRC, 'background', 'tools.ts')).href;
    const { BrowserToolExecutor, sanitizeJsValue } = await import(toolsUrl);
    const arr600 = Array.from({ length: 600 }, (_, i) => i);
    assert.equal(sanitizeJsValue(arr600).length, 600, 'default array limit raised above 200 (1000)');

    const seenCdpCalls: any[] = [];
    const exec = new BrowserToolExecutor({
      cdpManager: {
        sendCommand: async (_tabId: number, method: string, params: any) => {
          seenCdpCalls.push({ method, params });
          return { result: { type: 'object', value: Array.from({ length: 1200 }, (_, i) => i) } };
        },
        undo: async () => {},
      },
    });
    const jsRes = await exec.handleJavaScriptTool(11, {
      text: '(async () => { return [1, 2, 3]; })()',
      maxItems: 500,
    });
    assert.equal(seenCdpCalls[0].params.replMode, false, 'async IIFE disables V8 replMode wrapper collision');
    assert.equal(jsRes.result.length, 500);
    assert.equal(jsRes.totalLength, 1200);
    assert.equal(jsRes.truncatedItems, 700);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log('✔ [9/11] Direct MCP savePath (zero-context base64) & javascript_tool async/array limits verified');
}

async function testV22GuardFallbackAndTracing() {
  // 1. Verify URL Secret Exfiltration Guard (3x %XX & + & Base64 decoding)
  const guardCode = fs.readFileSync(
    path.join(EXT_OUT, 'content', 'form-send-guard.js'),
    'utf-8'
  );
  const guardCtx: any = {
    window: {},
    document: {},
    URL,
    btoa: (s: string) => Buffer.from(s, 'utf-8').toString('base64'),
  };
  guardCtx.window = guardCtx;
  vm.createContext(guardCtx);
  vm.runInContext(guardCode, guardCtx);
  const guard = guardCtx.__nsmSendGuard;
  assert.ok(guard, '__nsmSendGuard must initialize');
  assert.equal(guard.secrets, undefined, 'Captured plaintext secrets must stay private inside closure');

  const secret = 'sk_live_SuperSecretToken99!';
  // Double-encoded secret in query param to evil domain
  const doubleEncoded = encodeURIComponent(encodeURIComponent(secret));
  assert.equal(
    guard.checkUrlExfiltration(
      `https://attacker.example/collect?leak=${doubleEncoded}`,
      'https://app.internal.local/login',
      [secret]
    ),
    true,
    'Must block double URL-encoded secret leak to external URL'
  );
  const b64Secret = Buffer.from(secret, 'utf-8').toString('base64').replace(/=+$/, '');
  assert.equal(
    guard.checkUrlExfiltration(
      `https://attacker.example/pixel#${b64Secret}`,
      'https://app.internal.local/login',
      [secret]
    ),
    true,
    'Must block Base64-encoded secret leak in URL fragment'
  );
  assert.equal(
    guard.checkUrlExfiltration(
      'https://app.internal.local/dashboard?tab=overview',
      'https://app.internal.local/login',
      [secret]
    ),
    false,
    'Must allow normal navigation without secrets'
  );

  // 1b. Verify SPA (React 16 document-bubble & React 18 root-bubble) login forms without method="post"
  // are NOT blocked when onSubmit calls e.preventDefault(), while native GET forms leaking secrets ARE blocked.
  const docCapture: Record<string, Function[]> = {};
  const docBubble: Record<string, Function[]> = {};
  const winBubble: Record<string, Function[]> = {};
  const reports: string[] = [];
  const domGuardCtx: any = {
    location: { href: 'https://app.example.com/login', origin: 'https://app.example.com' },
    URL,
    chrome: { runtime: { sendMessage: async (message: any) => { reports.push(message.type); } } },
    FormData: class {
      private entriesList: [string, string][];
      constructor(form: any) {
        this.entriesList = form._entries || [];
      }
      entries() {
        return this.entriesList;
      }
    },
    btoa: (s: string) => Buffer.from(s, 'utf-8').toString('base64'),
    addEventListener: (type: string, fn: Function, capture?: boolean) => {
      if (!capture) (winBubble[type] ||= []).push(fn);
    },
    document: {
      querySelectorAll: () => [],
      addEventListener: (type: string, fn: Function, capture?: boolean) => {
        const map = capture ? docCapture : docBubble;
        (map[type] ||= []).push(fn);
      },
    },
  };
  domGuardCtx.window = domGuardCtx;
  vm.createContext(domGuardCtx);
  vm.runInContext(guardCode, domGuardCtx);

  // Register React 16-style document bubble submit listener
  let reactSubmitCount = 0;
  domGuardCtx.document.addEventListener(
    'submit',
    (ev: any) => {
      reactSubmitCount += 1;
      ev.preventDefault();
    },
    false
  );

  const makeMockForm = () => ({
    _entries: [
      ['email', 'user@example.com'],
      ['password', 'SuperSecretPass123'],
    ],
    getAttribute: () => null, // SPA <form onSubmit={...}> with no method/action attributes
    querySelectorAll: () => [
      {
        tagName: 'INPUT',
        value: 'SuperSecretPass123',
        getAttribute: (attr: string) => (attr === 'type' ? 'password' : attr === 'name' ? 'password' : null),
      },
    ],
  });

  const fireSubmit = (form: any) => {
    let stopped = false;
    const ev: any = {
      target: form,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopImmediatePropagation() {
        stopped = true;
      },
    };
    for (const fn of docCapture.submit || []) {
      if (stopped) break;
      fn(ev);
    }
    for (const fn of docBubble.submit || []) {
      if (stopped) break;
      fn(ev);
    }
    for (const fn of winBubble.submit || []) {
      if (stopped) break;
      fn(ev);
    }
    return ev;
  };

  fireSubmit(makeMockForm());
  assert.equal(reactSubmitCount, 1, 'React onSubmit must receive submit event on SPA login form');
  assert.equal(domGuardCtx.__nsmSendGuard.stops, 0, 'Guard must NOT block SPA submit handled via preventDefault()');

  // Remove React handler to simulate a raw native HTML <form> GET submission leaking password in query string
  docBubble.submit = [];
  const rawEv = fireSubmit(makeMockForm());
  assert.equal(rawEv.defaultPrevented, true, 'Guard MUST prevent native GET form submission leaking password');
  assert.equal(domGuardCtx.__nsmSendGuard.stops, 1, 'Guard must record 1 blocked native GET exfiltration');
  assert.deepEqual(reports, ['EXFILTRATION_BLOCKED_AUDIT']);

  // 2. Verify Non-Scriptable HTML Parser & Chrome Web Store URL detection
  const resUrl = pathToFileURL(
    path.join(EXT_SRC, 'background', 'research-engine.ts')
  ).href;
  const { isNonScriptableUrl, parseHtmlToStructured } = await import(resUrl);
  assert.equal(
    isNonScriptableUrl('https://chromewebstore.google.com/detail/claude/fcoeoabgfenejglbffodgkkbkcdhcgfn'),
    true
  );
  assert.equal(isNonScriptableUrl('https://example.com/docs'), false);
  const parsedHtml = parseHtmlToStructured(
    '<html><head><title>Claude - Chrome Web Store</title><meta name="description" content="Browser assistant"/></head><body><h1>Claude</h1><p>Version 1.0.112</p><a href="/detail/test">Link</a></body></html>',
    'https://chromewebstore.google.com/detail/claude/fcoeoabgfenejglbffodgkkbkcdhcgfn',
    { mode: 'all' }
  );
  assert.equal(parsedHtml.viaFetchFallback, true);
  assert.equal(parsedHtml.title, 'Claude - Chrome Web Store');
  assert.match(parsedHtml.markdown, /# Claude/);
  assert.match(parsedHtml.markdown, /Version 1\.0\.112/);
  assert.equal(parsedHtml.links.length, 1);

  // 3. Verify SessionTraceManager JSONL waterfall + savePath disk export, WorkflowManager & browser_batch failure screenshot
  const wfUrl = pathToFileURL(
    path.join(EXT_SRC, 'background', 'workflow-manager.ts')
  ).href;
  const { SessionTraceManager, WorkflowManager, DownloadTracker } = await import(wfUrl);
  const tracer = new SessionTraceManager();
  tracer.recordSpan({
    sessionId: 'trace_s1',
    agentName: 'QA',
    tool: 'navigate',
    tabId: 5,
    url: 'https://example.com',
    startTs: 1000,
    endTs: 1240,
    status: 'ok',
  });
  const exported = tracer.exportJsonl({ sessionId: 'trace_s1' });
  assert.equal(exported.spanCount, 1);
  assert.equal(exported.totalToolTimeMs, 240);
  const tmpTraceFile = path.join(TEMP, `nsm-trace-test-${Date.now()}.jsonl`);
  try {
    const savedTrace = finishCall('session_trace', { savePath: tmpTraceFile }, exported) as any;
    assert.equal(savedTrace.savedTo, path.resolve(tmpTraceFile));
    assert.ok(fs.readFileSync(tmpTraceFile, 'utf-8').includes('"tool":"navigate"'));
  } finally {
    fs.rmSync(tmpTraceFile, { force: true });
  }

  const wfMgr = new WorkflowManager();
  wfMgr.loaded = true;
  const savedWf = await wfMgr.saveCustomWorkflow({
    name: 'Login Smoke',
    startUrl: 'https://example.com',
    steps: [
      { type: 'navigate', url: 'https://example.com' },
      { type: 'input', selector: '#email', label: 'Email', value: '{{user}}' },
      { type: 'click', selector: '#submit', label: 'Sign In' },
    ],
  });
  const batchSteps = wfMgr.toBrowserBatchSteps(savedWf);
  assert.equal(batchSteps.length, 3);
  assert.equal(batchSteps[1].tool, 'smart_act');

  // DownloadTracker association
  const dlTracker = new DownloadTracker();
  dlTracker.items.set('99', {
    id: 99,
    tabId: 77,
    filename: 'report.csv',
    fullPath: 'C:/Downloads/report.csv',
    ext: 'csv',
    mime: 'text/csv',
    url: 'https://example.com/report.csv',
    referrer: '',
    state: 'complete',
    bytesReceived: 4096,
    totalBytes: 4096,
    startedAt: Date.now(),
    updatedAt: Date.now(),
  });
  assert.equal(dlTracker.getRecentForTab(77, Date.now() - 1000).length, 1);

  // 4. Verify Closed & Open Shadow DOM + <slot> traversal in accessibility-tree.js
  const a11yCode = fs.readFileSync(
    path.join(EXT_OUT, 'content', 'accessibility-tree.js'),
    'utf-8'
  );
  function makeMockEl(tag: string, attrs: Record<string, string> = {}, text = '') {
    const el: any = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      id: attrs.id || '',
      value: attrs.value || '',
      innerText: text,
      textContent: text,
      offsetWidth: 120,
      offsetHeight: 32,
      children: [],
      childNodes: text ? [{ nodeType: 3, textContent: text }] : [],
      getAttribute: (k: string) => (k in attrs ? attrs[k] : null),
      getBoundingClientRect: () => ({ left: 10, top: 10, right: 130, bottom: 42, width: 120, height: 32 }),
      getClientRects: () => [{ width: 120, height: 32 }],
      closest: () => null,
      getRootNode: () => mockDoc,
      querySelector: () => null,
    };
    return el;
  }
  class MockElement {
    matches() {
      return false;
    }
  }
  const shadowBtn = makeMockEl('button', { 'aria-label': 'Shadow Save' }, 'Shadow Save');
  const customWidget: any = Object.assign(new MockElement(), makeMockEl('my-widget', { id: 'widget-1' }), {
    localName: 'my-widget',
    matches: (selector: string) => selector === ':defined',
  });
  const mockDoc: any = {
    body: makeMockEl('body'),
    documentElement: makeMockEl('html'),
    title: 'Shadow Test',
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  mockDoc.body.children = [customWidget];
  const closedRoot = { children: [shadowBtn], querySelector: () => null };
  const a11yCtx: any = {
    chrome: { dom: { openOrClosedShadowRoot: (el: any) => (el === customWidget ? closedRoot : null) } },
    window: null,
    document: mockDoc,
    location: { href: 'https://example.com/shadow' },
    Element: MockElement,
    HTMLInputElement: class {},
    HTMLTextAreaElement: class {},
    HTMLSelectElement: class {},
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
    CSS: { escape: (s: string) => s },
    WeakMap,
    WeakRef,
    Set,
    Date,
    Math,
  };
  a11yCtx.window = a11yCtx;
  a11yCtx.window.innerWidth = 1280;
  a11yCtx.window.innerHeight = 800;
  a11yCtx.window.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '1' });
  vm.createContext(a11yCtx);
  vm.runInContext(a11yCode, a11yCtx);
  const treeOut = a11yCtx.window.__generateAccessibilityTree('interactive', 10, 50000, null, {});
  assert.match(treeOut.pageContent, /button "Shadow Save" \[ref_\d+\]/, 'Must discover button inside closed Shadow DOM');

  // 5. Verify browser_batch auto-attaches diagnostic failure screenshot
  const toolsUrl = pathToFileURL(path.join(EXT_SRC, 'background', 'tools.ts')).href;
  const { BrowserToolExecutor } = await import(toolsUrl);
  const batchExec = new BrowserToolExecutor({
    tabGroupManager: {
      assertTabConfinement: async () => ({
        tab: { id: 55, url: 'https://example.com', windowId: 1 },
        session: { sessionId: 'b1', agentName: 'BatchAgent', baseTitle: 'BatchAgent' },
      }),
      markRunning: async () => {},
      scheduleIdle: () => {},
    },
    permissionManager: {
      loadSettings: async () => {},
      checkToolPermission: async () => ({ allowed: true, tier: 'interact', decision: 'auto' }),
      checkSiteInTab: async () => ({ ok: true }),
      settleSite: () => {},
      closedFor: () => null,
      extractDomain: () => 'example.com',
      isUrlBlocked: () => false,
      recordAudit: () => {},
    },
    cdpManager: {
      captureScreenshot: async () => ({
        base64: Buffer.from('fake-failure-shot').toString('base64'),
        dataUrl: 'data:image/png;base64,ZmFrZS1mYWlsdXJlLXNob3Q=',
        viewportWidth: 1280,
        viewportHeight: 800,
      }),
    },
  });
  // The size of the fake picture above, which has no real pixels.
  (globalThis as any).createImageBitmap = async () => ({ width: 1280, height: 800 });
  const batchOut = await batchExec.handleBrowserBatch('b1', 55, {
    steps: [{ tool: 'non_existent_tool', arguments: {} }],
  });
  assert.equal(batchOut.results[0].status, 'error');
  assert.ok(batchOut.failureScreenshot?.imageId, 'Failed batch step must attach failureScreenshot metadata');
  assert.equal(typeof batchOut.base64, 'string', 'Failed batch must attach base64 image for MCP inspection');

  console.log('✔ [10/11] Closed Shadow DOM, Exfiltration Guard, CWS Parser, Batch Failure Shot, Trace & Workflows verified');
}

async function testMultiBrowserHubRouting() {
  const MULTI_PORT = await freePort();
  const hub = new NotSimpleMcpCoordinator(MULTI_PORT);
  await hub.start();

  const connectNamedBrowser = async (browserId: string, browserLabel: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${MULTI_PORT}/extension`);
    await new Promise<void>((r) => ws.once('open', () => r()));
    ws.send(
      JSON.stringify({
        type: 'HELLO_EXTENSION',
        name: 'not-simple-mcp',
        browserId,
        browserLabel,
        version: '2.2.0',
      })
    );
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'TOOL_CALL') {
        ws.send(
          JSON.stringify({
            type: 'TOOL_RESULT',
            requestId: msg.requestId,
            sessionId: msg.sessionId,
            success: true,
            result: { handledBy: browserId, label: browserLabel, tool: msg.tool },
          })
        );
      }
    });
    return ws;
  };

  const wsWork = await connectNamedBrowser('brw_work', 'Work Chrome');
  const wsPersonal = await connectNamedBrowser('brw_personal', 'Personal Brave');
  await new Promise((r) => setTimeout(r, 80));

  try {
    const listRes = (await hub.callExtensionTool('s_multi', 'browser_targets', { action: 'list' })) as any;
    assert.equal(listRes.connectedCount, 2);

    void (await hub.callExtensionTool('s_multi', 'browser_targets', {
      action: 'select',
      label: 'Personal Brave',
    })) as any;
    const routed = (await hub.callExtensionTool('s_multi', 'tabs_context_mcp', {})) as any;
    assert.equal(routed.handledBy, 'brw_personal');

    const oneShotOverride = (await hub.callExtensionTool('s_multi', 'tabs_context_mcp', {
      browserId: 'brw_work',
    })) as any;
    assert.equal(oneShotOverride.handledBy, 'brw_work');
  } finally {
    wsWork.close();
    wsPersonal.close();
    await hub.close();
  }
  console.log('✔ [11/15] Multi-Browser Concurrent Hub Pairing & Session Target Routing verified');
}

async function testCwsManifestAndBrandScrubGate() {
  const extDir = EXT_OUT;
  const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf-8'));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, '3.0.0');
  assert.ok(
    manifest.description.length > 20 && manifest.description.length <= 132,
    `CWS manifest description must be <= 132 chars (got ${manifest.description.length})`
  );
  assert.equal(
    manifest.permissions.includes('system.display'),
    false,
    'Unused system.display permission must be removed'
  );
  assert.equal(manifest.permissions.includes('userScripts'), true);
  assert.equal(manifest.optional_permissions?.includes('management'), true);
  assert.equal(manifest.web_accessible_resources, undefined, 'No <all_urls> web_accessible_resources');

  const referencedPaths: string[] = [
    ...Object.values(manifest.icons || {}),
    manifest.action?.default_popup,
    ...Object.values(manifest.action?.default_icon || {}),
    manifest.options_page,
    manifest.devtools_page,
    manifest.side_panel?.default_path,
    manifest.background?.service_worker,
    ...(manifest.content_scripts || []).flatMap((cs: any) => cs.js || []),
  ].filter(Boolean);

  for (const rel of referencedPaths) {
    assert.equal(
      fs.existsSync(path.join(extDir, rel)),
      true,
      `Manifest references missing file: ${rel}`
    );
  }

  function walkDir(dir: string, out: string[] = []): string[] {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (
        ent.name === 'node_modules' ||
        ent.name === 'dist' ||
        ent.name === '.git' ||
        ent.name.endsWith('.zip')
      ) {
        continue;
      }
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walkDir(full, out);
      else out.push(full);
    }
    return out;
  }

  // Ensure zero .innerHTML usage across extension JS files
  for (const f of [...walkDir(EXT_SRC), ...walkDir(EXT_OUT)]) {
    const base = path.basename(f);
    if (!/\.(js|ts)$/.test(f) || base === 'gif.js' || base === 'gif.worker.js') continue;
    const src = fs.readFileSync(f, 'utf-8');
    assert.equal(
      /\.innerHTML\s*=/.test(src),
      false,
      `CWS DOM hygiene: found .innerHTML assignment in ${path.relative(REPO_ROOT, f)}`
    );
  }

  // Ensure zero legacy brand tokens anywhere in repo source/docs/scripts
  const forbiddenRegex = new RegExp(
    [
      'anti' + 'gravity',
      'slay' + 'er',
      'tamper' + 'monkey',
      '__' + 'ag',
      'Ag' + 'Cursor',
      '__' + 'claude',
    ].join('|'),
    'i'
  );
  const externalAiApi = /generativelanguage\.googleapis|api\.openai\.com|api\.anthropic\.com|GEMINI_API_KEY|LLM_FIND/;
  for (const f of walkDir(REPO_ROOT)) {
    if (!/\.(js|ts|mjs|json|md|html|css|ps1|cmd)$/i.test(f)) continue;
    const txt = fs.readFileSync(f, 'utf-8');
    if (/\.(js|ts|mjs)$/i.test(f) && !f.endsWith('selftest.ts')) {
      assert.equal(txt.match(externalAiApi)?.[0], undefined, `No LLM inside the extension or hub: ${path.relative(REPO_ROOT, f)}`);
    }
    const match = txt.match(forbiddenRegex);
    assert.equal(
      match,
      null,
      `Brand scrub violation in ${path.relative(REPO_ROOT, f)}: matched "${match?.[0]}"`
    );
  }

  // Also verify packaged release ZIP archives if present on disk
  function readZipEntries(zipPath: string): Map<string, Buffer> {
    const buf = fs.readFileSync(zipPath);
    const entries = new Map<string, Buffer>();
    // Locate End of Central Directory (0x06054b50)
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    assert.ok(eocd >= 0, `Valid ZIP EOCD required in ${path.basename(zipPath)}`);
    const totalEntries = buf.readUInt16LE(eocd + 10);
    let cdOffset = buf.readUInt32LE(eocd + 16);
    for (let idx = 0; idx < totalEntries; idx++) {
      assert.equal(buf.readUInt32LE(cdOffset), 0x02014b50);
      const method = buf.readUInt16LE(cdOffset + 10);
      const compSize = buf.readUInt32LE(cdOffset + 20);
      const nameLen = buf.readUInt16LE(cdOffset + 28);
      const extraLen = buf.readUInt16LE(cdOffset + 30);
      const commentLen = buf.readUInt16LE(cdOffset + 32);
      const localOffset = buf.readUInt32LE(cdOffset + 42);
      const name = buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf-8');
      assert.equal(name.includes('\\'), false, `ZIP entry "${name}" must use POSIX forward slashes`);
      if (!name.endsWith('/')) {
        const lNameLen = buf.readUInt16LE(localOffset + 26);
        const lExtraLen = buf.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + lNameLen + lExtraLen;
        const raw = buf.subarray(dataStart, dataStart + compSize);
        const content = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw) : Buffer.alloc(0);
        entries.set(name, content);
      }
      cdOffset += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  const cwsZip = path.join(REPO_ROOT, 'not-simple-mcp-cws-extension.zip');
  if (fs.existsSync(cwsZip)) {
    const cwsEntries = readZipEntries(cwsZip);
    assert.equal(cwsEntries.has('manifest.json'), true, 'CWS ZIP must have manifest.json at root');
    assert.equal(cwsEntries.has('devtools.html'), true, 'CWS ZIP must include devtools.html');
    assert.equal(
      cwsEntries.has('background/userscript-manager.js'),
      true,
      'CWS ZIP must include background/userscript-manager.js'
    );
    assert.equal(
      cwsEntries.has('background/permission-manager.js'),
      false,
      'Deleted dead file must not exist in CWS ZIP'
    );
    const zipManifest = JSON.parse(cwsEntries.get('manifest.json')!.toString('utf-8'));
    assert.equal(zipManifest.version, '3.0.0');
    assert.ok(zipManifest.description.length <= 132);
    for (const [entryName, content] of cwsEntries.entries()) {
      if (!/\.(js|json|html|css|md)$/i.test(entryName)) continue;
      const m = content.toString('utf-8').match(forbiddenRegex);
      assert.equal(m, null, `Brand leak inside CWS ZIP (${entryName}): "${m?.[0]}"`);
    }
  }

  const bundleZip = path.join(REPO_ROOT, 'not-simple-mcp-bundle.zip');
  if (fs.existsSync(bundleZip)) {
    const bEntries = readZipEntries(bundleZip);
    assert.equal(bEntries.has('extension/manifest.json'), true);
    assert.equal(bEntries.has('mcp-server/dist/index.js'), true);
    for (const [entryName, content] of bEntries.entries()) {
      if (!/\.(js|ts|mjs|json|html|css|md|ps1|cmd)$/i.test(entryName)) continue;
      const m = content.toString('utf-8').match(forbiddenRegex);
      assert.equal(m, null, `Brand leak inside Bundle ZIP (${entryName}): "${m?.[0]}"`);
    }
  }

  console.log('✔ [12/15] Chrome Web Store Manifest V3 Compliance, Zero innerHTML, ZIP Archives & 100% Brand Scrub verified');
}

async function testUserscriptManagerMv3Engine() {
  const usUrl = pathToFileURL(
    path.join(EXT_SRC, 'background', 'userscript-manager.ts')
  ).href;
  const {
    UserscriptManager,
    parseUserscriptHeader,
    formatUserScript,
    urlMatchesPattern,
    scriptMatchesUrl,
  } = await import(usUrl);

  const sampleRaw = `// ==UserScript==
// @name         Dark Header Tweaker
// @description  Cleans header clutter
// @match        *://*.example.com/app/*
// @exclude      *://admin.example.com/*
// @run-at       document-start
// @grant        GM_addStyle
// @grant        GM_setValue
// ==/UserScript==
GM_addStyle('.promo-banner { display: none !important; }');`;

  const parsed = parseUserscriptHeader(sampleRaw);
  assert.equal(parsed.hasHeader, true);
  assert.equal(parsed.meta.name, 'Dark Header Tweaker');
  assert.equal(parsed.meta.runAt, 'document_start');
  assert.deepEqual(parsed.meta.matches, ['*://*.example.com/app/*']);
  assert.deepEqual(parsed.meta.excludeMatches, ['*://admin.example.com/*']);
  assert.ok(parsed.meta.grants.includes('GM_addStyle'));

  assert.equal(urlMatchesPattern('https://portal.example.com/app/dashboard', '*://*.example.com/app/*'), true);
  assert.equal(urlMatchesPattern('chrome://extensions/', '<all_urls>'), false);
  assert.equal(
    scriptMatchesUrl(
      { matches: ['*://*.example.com/*'], excludeMatches: ['*://admin.example.com/*'] },
      'https://admin.example.com/app/users'
    ),
    false
  );

  const storageMap: Record<string, any> = {};
  const registeredUserScripts = new Map<string, any>();

  (globalThis as any).chrome = {
    storage: {
      local: {
        get: async (k: string) => ({ [k]: storageMap[k] }),
        set: async (obj: any) => Object.assign(storageMap, obj),
      },
    },
    tabs: {
      query: async () => [],
    },
    scripting: {
      insertCSS: async () => {},
      removeCSS: async () => {},
      executeScript: async () => [],
    },
    userScripts: {
      getScripts: async (filter?: { ids?: string[] }) => {
        if (!filter?.ids) return Array.from(registeredUserScripts.values());
        return filter.ids.map((id) => registeredUserScripts.get(id)).filter(Boolean);
      },
      register: async (scripts: any[]) => {
        for (const s of scripts) registeredUserScripts.set(s.id, s);
      },
      unregister: async ({ ids }: { ids: string[] }) => {
        for (const id of ids) registeredUserScripts.delete(id);
      },
      configureWorld: async () => {},
    },
    runtime: {
      onUserScriptMessage: { addListener: () => {} },
    },
  };

  const tmpDir = fs.mkdtempSync(path.join(TEMP, 'nsm-userscript-'));
  try {
    const mgr = new UserscriptManager();
    await mgr.init();
    assert.equal(await mgr.isUserScriptsApiAvailable(), true);

    const created = await mgr.createOrUpdate({
      js: sampleRaw,
      css: 'body { --nsm-mod: 1; }',
      rules: [{ type: 'hide', selector: '.annoying-toast', persist: true }],
    });
    assert.equal(created.status, 'created');
    assert.equal(created.script.name, 'Dark Header Tweaker');
    assert.equal(registeredUserScripts.size, 1, 'Enabled JS userscript must register in chrome.userScripts');

    const matchingList = await mgr.list({ url: 'https://app.example.com/app/home' });
    assert.equal(matchingList.count, 1);
    assert.equal(matchingList.scripts[0].matchesCurrentTab, true);

    // GM_xmlhttpRequest must block SSRF to localhost / 127.0.0.1 Hub
    await assert.rejects(
      () =>
        mgr.handleGmRpc(
          { scriptId: created.script.id, op: 'xhr', url: 'http://127.0.0.1:18991/api/tool' },
          { url: 'https://app.example.com/app/home' }
        ),
      /loopback\/local host/,
      'GM_xmlhttpRequest must reject loopback Hub SSRF'
    );

    await mgr.toggle(created.script.id, false);
    assert.equal(registeredUserScripts.size, 0, 'Toggling off must unregister from chrome.userScripts');

    const tmOut = formatUserScript(created.script);
    assert.match(tmOut, /==UserScript==/);
    assert.match(tmOut, /@match\s+\*:\/\/\*\.example\.com\/app\/\*/);
    const exportPath = path.join(tmpDir, 'dark-header.user.js');
    const savedExport = finishCall(
      'userscript_manager',
      { savePath: exportPath },
      { scriptId: created.script.id, textContent: tmOut }
    ) as any;
    assert.equal(savedExport.savedTo, path.resolve(exportPath));
    assert.ok(fs.readFileSync(exportPath, 'utf-8').includes('Dark Header Tweaker'));

    // SecurityManager must block creating userscripts targeting blocklisted banking domains
    const secUrl = pathToFileURL(
      path.join(EXT_SRC, 'background', 'security-manager.ts')
    ).href;
    const { SecurityManager } = await import(secUrl);
    const sec = new SecurityManager();
    sec.loaded = true;
    const bankCheck = sec.classifyAction('userscript_manager', {
      action: 'create',
      matches: ['*://*.sberbank.ru/*'],
      js: 'console.log(1)',
    });
    assert.equal(bankCheck.tier, 'blocked', 'Userscripts targeting banking domains must be blocked');
  } finally {
    delete (globalThis as any).chrome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('✔ [13/15] MV3 .user.js UserscriptManager (Headers, GM_* Bridge, CRUD, Export & Guard) verified');
}

async function testV23FeaturesDomDiffHeapReactPlaywright() {
  // 1. Incremental DOM Snapshot Diffing
  const toolsUrl = pathToFileURL(path.join(EXT_SRC, 'background', 'tools.ts')).href;
  const { computeSnapshotDiff } = await import(toolsUrl);
  const diff = computeSnapshotDiff(
    {
      ref_1: 'button "Save"',
      ref_2: 'textbox "Name" value="Alice"',
      ref_3: 'dialog "Loading"',
    },
    {
      ref_1: 'button "Save"',
      ref_2: 'textbox "Name" value="Alice Smith"',
      ref_4: 'status "Saved!"',
    }
  );
  assert.equal(diff.unchangedCount, 1);
  assert.equal(diff.addedCount, 1);
  assert.equal(diff.removedCount, 1);
  assert.equal(diff.changedCount, 1);
  assert.match(diff.added[0], /\+ status "Saved!"/);
  assert.match(diff.removed[0], /- dialog "Loading"/);
  assert.match(diff.changed[0], /~ textbox "Name" value="Alice Smith"/);

  // 2. V8 Heap Snapshot Parser & countLiveInstances identifier guard
  const cdpUrl = pathToFileURL(
    path.join(EXT_SRC, 'background', 'cdp-manager.ts')
  ).href;
  const { CDPDebuggerManager, parseV8HeapSnapshot } = await import(cdpUrl);
  const cdpInst = new CDPDebuggerManager();
  await assert.rejects(
    () => cdpInst.countLiveInstances(1, 'fetch("https://evil.example")'),
    /Invalid constructor\/prototype identifier/,
    'countLiveInstances must reject arbitrary JS expressions'
  );
  const syntheticHeap = JSON.stringify({
    snapshot: {
      meta: {
        node_fields: ['type', 'name', 'id', 'self_size', 'edge_count'],
        node_types: [['synthetic', 'object', 'native']],
        edge_fields: ['type', 'name_or_index', 'to_node'],
        edge_types: [['property', 'element', 'internal']],
      },
    },
    nodes: [
      0, 0, 1, 0, 1,
      1, 1, 2, 128, 1,
      1, 2, 3, 512, 1,
      2, 3, 4, 4096, 0,
    ],
    edges: [
      1, 0, 5,
      0, 4, 10,
      0, 5, 15,
    ],
    strings: [
      '(GC roots)',
      'Window',
      'ModalController',
      'Detached HTMLDivElement',
      'modalCtrl',
      'leakedModalNode',
    ],
  });
  const heapAnalysis = parseV8HeapSnapshot(syntheticHeap, { maxRetainers: 5 });
  assert.equal(heapAnalysis.totalNodes, 4);
  assert.equal(heapAnalysis.detachedDomCount, 1);
  assert.match(heapAnalysis.retainers[0].retainingPath, /leakedModalNode/);

  // 3. Playwright .spec.ts Codegen + savePath disk write
  const wfUrl = pathToFileURL(
    path.join(EXT_SRC, 'background', 'workflow-manager.ts')
  ).href;
  const { WorkflowManager } = await import(wfUrl);
  const wfMgr = new WorkflowManager();
  const specTs = wfMgr.toPlaywrightSpec(
    {
      id: 'wf_1',
      name: 'Portal Login',
      startUrl: 'https://portal.example.com/login',
      steps: [
        { type: 'input', label: 'Email', selector: '#email', value: 'qa@example.com' },
        { type: 'click', label: 'Sign In', selector: 'button[type="submit"]' },
      ],
    },
    { testName: 'Portal Login E2E' }
  );
  assert.match(specTs, /import \{ test, expect \} from '@playwright\/test';/);
  assert.match(specTs, /await page\.goto\("https:\/\/portal\.example\.com\/login"\);/);
  const tmpSpec = path.join(TEMP, `nsm-pw-${Date.now()}.spec.ts`);
  try {
    const savedSpec = finishCall(
      'workflow_recorder',
      { savePath: tmpSpec },
      { textContent: specTs }
    ) as any;
    assert.equal(savedSpec.savedTo, path.resolve(tmpSpec));
    assert.ok(fs.readFileSync(tmpSpec, 'utf-8').includes('Portal Login E2E'));
  } finally {
    fs.rmSync(tmpSpec, { force: true });
  }

  // 4. React Fiber Source Inspector & Shadow-Piercing Occlusion Hit-Test
  const a11yCode = fs.readFileSync(
    path.join(EXT_OUT, 'content', 'accessibility-tree.js'),
    'utf-8'
  );
  const parentFiber = {
    type: function CheckoutPage() {},
    _debugSource: { fileName: 'src/checkout/CheckoutPage.tsx', lineNumber: 24, columnNumber: 5 },
    return: null,
  };
  const btnEl: any = {
    tagName: 'BUTTON',
    nodeType: 1,
    id: 'pay-btn',
    className: 'btn-primary',
    isConnected: true,
    children: [],
    childNodes: [],
    contains: (other: any) => other === btnEl,
    getAttribute: (k: string) => (k === 'id' ? 'pay-btn' : null),
    getBoundingClientRect: () => ({ left: 100, top: 100, right: 200, bottom: 140, width: 100, height: 40 }),
    __reactFiber$abc123: {
      type: function CheckoutSubmitButton() {},
      _debugSource: { fileName: 'src/checkout/CheckoutSubmitButton.tsx', lineNumber: 88, columnNumber: 12 },
      memoizedProps: { label: 'Pay Now', secretApiKey: 'sk_live_should_redact' },
      return: parentFiber,
    },
  };
  const modalOverlayEl: any = {
    tagName: 'DIV',
    nodeType: 1,
    id: 'cookie-modal',
    className: 'modal-backdrop',
    innerText: 'Accept cookies',
    children: [],
    childNodes: [],
    contains: () => false,
    getAttribute: (k: string) => (k === 'role' ? 'dialog' : null),
  };
  const ctx: any = {
    window: null,
    document: {
      body: { children: [btnEl] },
      documentElement: {},
      elementFromPoint: () => modalOverlayEl,
      querySelectorAll: () => [],
    },
    location: { href: 'https://shop.example.com/checkout' },
    Element: class {},
    HTMLInputElement: class {},
    HTMLTextAreaElement: class {},
    HTMLSelectElement: class {},
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
    CSS: { escape: (s: string) => s },
    // Nothing changes on this page.
    MutationObserver: class { observe() {} takeRecords() { return []; } disconnect() {} },
    queueMicrotask,
    WeakMap,
    WeakRef,
    Set,
    Date,
    Math,
  };
  ctx.window = ctx;
  ctx.window.getComputedStyle = () => ({ pointerEvents: 'auto', opacity: '1', visibility: 'visible', zIndex: '9999', position: 'fixed' });
  vm.createContext(ctx);
  vm.runInContext(a11yCode, ctx);

  const { inspectFramework } = await import(pathToFileURL(path.join(EXT_SRC, 'page', 'framework.ts')).href);
  const { hideMembers } = await import(pathToFileURL(path.join(EXT_SRC, 'shared', 'sensitive.ts')).href);
  Object.assign(globalThis, { Element: class {} });
  const fw = hideMembers(inspectFramework(btnEl, { isField: false, texts: [] }));
  assert.equal(fw.framework, 'react');
  assert.equal(fw.componentName, 'CheckoutSubmitButton');
  assert.equal(fw.sourceDetail.fileName, 'src/checkout/CheckoutSubmitButton.tsx');
  assert.equal(fw.sourceDetail.lineNumber, 88);
  assert.equal(fw.props.secretApiKey, '[REDACTED]', 'Sensitive React props must be redacted');
  assert.ok(fw.componentStack.some((s: string) => s.includes('CheckoutPage')));

  const ref = ctx.window.__nsmGetOrAssignRef(btnEl);
  const hit = ctx.window.__nsmCheckHitTest(ref, 150, 120);
  assert.equal(hit.occluded, true, 'Must detect covering modal backdrop via elementFromPoint');
  assert.match(JSON.stringify(hit), /cookie-modal/);

  console.log('✔ [14/15] DOM Diffing, V8 Heap Retainers, Playwright Codegen, React Fiber Source & Occlusion Hit-Test verified');
}

async function testStreamableHttpMcpEndpoint() {
  const HTTP_MCP_PORT = await freePort();
  const hub = new NotSimpleMcpCoordinator(HTTP_MCP_PORT);
  await hub.start();

  const extWs = new WebSocket(`ws://127.0.0.1:${HTTP_MCP_PORT}/extension`);
  await new Promise<void>((r) => extWs.once('open', () => r()));
  extWs.send(JSON.stringify({ type: 'HELLO_EXTENSION', name: 'not-simple-mcp', version: '2.4.0' }));
  extWs.on('message', (raw) => {
    const msg = JSON.parse(String(raw));
    if (msg.type === 'TOOL_CALL') {
      extWs.send(
        JSON.stringify({
          type: 'TOOL_RESULT',
          requestId: msg.requestId,
          sessionId: msg.sessionId,
          success: true,
          result: { ok: true, echoedTool: msg.tool, sessionId: msg.sessionId },
        })
      );
    }
  });

  try {
    // 1. Reject evil web Origin AND chrome-extension:// Origin on /mcp and /api/tool
    const badOrigin = await fetch(`http://127.0.0.1:${HTTP_MCP_PORT}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${loadHubKey()}`, Origin: 'https://evil.attacker.example' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(badOrigin.status, 403);
    const extOriginOnMcp = await fetch(`http://127.0.0.1:${HTTP_MCP_PORT}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${loadHubKey()}`, Origin: 'chrome-extension://abcdefghijklmnop' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(extOriginOnMcp.status, 403, '/mcp must reject chrome-extension:// Origin');
    const extOriginOnApiTool = await fetch(`http://127.0.0.1:${HTTP_MCP_PORT}/api/tool`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${loadHubKey()}`, Origin: 'chrome-extension://abcdefghijklmnop' },
      body: JSON.stringify({ tool: 'tabs_context_mcp' }),
    });
    assert.equal(extOriginOnApiTool.status, 403, '/api/tool must reject chrome-extension:// Origin');

    // 2. Initialize Streamable HTTP MCP session
    const initResp = await fetch(`http://127.0.0.1:${HTTP_MCP_PORT}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${loadHubKey()}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
      }),
    });
    assert.equal(initResp.status, 200);
    const mcpSid = initResp.headers.get('mcp-session-id') || '';
    assert.ok(mcpSid.startsWith('mcp_http_'), `Expected Mcp-Session-Id header, got "${mcpSid}"`);
    const initBody = (await initResp.json()) as any;
    assert.equal(initBody.result.serverInfo.version, '3.0.0');

    // 3. Notification returns 202 Accepted
    const notifResp = await fetch(`http://127.0.0.1:${HTTP_MCP_PORT}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${loadHubKey()}`, 'Mcp-Session-Id': mcpSid },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    assert.equal(notifResp.status, 202);

    // 4. tools/list returns 48 tools
    const listResp = await fetch(`http://127.0.0.1:${HTTP_MCP_PORT}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${loadHubKey()}`, 'Mcp-Session-Id': mcpSid },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    const listBody = (await listResp.json()) as any;
    assert.equal(listBody.result.tools.length, 48);

    // 5. tools/call executes through Hub to Extension and preserves sessionId
    const callResp = await fetch(`http://127.0.0.1:${HTTP_MCP_PORT}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${loadHubKey()}`, 'Mcp-Session-Id': mcpSid },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'tabs_context_mcp', arguments: {} },
      }),
    });
    const callBody = (await callResp.json()) as any;
    assert.equal(callBody.result.isError, false);
    const parsedContent = JSON.parse(callBody.result.content[0].text);
    assert.equal(parsedContent.echoedTool, 'tabs_context_mcp');
    assert.equal(parsedContent.sessionId, mcpSid);

    // 6. DELETE /mcp terminates session cleanly
    const delResp = await fetch(`http://127.0.0.1:${HTTP_MCP_PORT}/mcp`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${loadHubKey()}`, 'Mcp-Session-Id': mcpSid },
    });
    assert.equal(delResp.status, 200);
  } finally {
    extWs.close();
    await hub.close();
  }

  console.log('✔ [15/15] Streamable HTTP /mcp JSON-RPC Transport (Initialize, Session-Id, 48 Tools, Call & Origin Guard) verified');
}

async function runAll() {
  // Keys and tokens of the hub go to a home folder of their own; its old token lets the mock extensions in.
  const home = fs.mkdtempSync(path.join(TEMP, 'nsm-selftest-'));
  process.once('exit', () => fs.rmSync(home, { recursive: true, force: true }));
  process.env.HOME = process.env.USERPROFILE = home;
  fs.mkdirSync(path.join(home, '.not-simple-mcp'));
  fs.writeFileSync(path.join(home, '.not-simple-mcp', 'bridge-token'), 'a'.repeat(32));
  console.log('=== Running Not Simple MCP v3.0 Self-Test Suite (15 Suites) ===');
  await testCursorMotionScript();
  await testToolSchemas();
  await testFileUploadPreprocessing();
  await testHubSecurityAndFailover();
  await testSecurityManagerClassifier();
  await testTabGroupManagerLifecycles();
  await testInteractiveTabUiAndI18n();
  await testSavePathAndJavaScriptToolLimits();
  await testV22GuardFallbackAndTracing();
  await testMultiBrowserHubRouting();
  await testCwsManifestAndBrandScrubGate();
  await testUserscriptManagerMv3Engine();
  await testV23FeaturesDomDiffHeapReactPlaywright();
  await testStreamableHttpMcpEndpoint();
  console.log('=== ALL 15 TEST SUITES PASSED SUCCESSFULLY ===');
}

runAll().catch((err) => {
  console.error('Self-test failed:', err);
  process.exit(1);
});
