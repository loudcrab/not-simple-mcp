#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension');
const PORT = Number(process.env.PORT || 18977);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.mp3': 'audio/mpeg' };

const now = Date.now();
const sessions = [
  { sessionId: 'claude-review', groupTitle: 'Review PR 1472', groupColor: 'blue', tabCount: 3, lifecycle: 'auto', status: 'running', matchesCurrentTab: true, tabs: [] },
  { sessionId: 'agy-research', groupTitle: 'Research', groupColor: 'purple', tabCount: 5, lifecycle: 'keep', status: 'idle', tabs: [] },
  { sessionId: 'cursor-qa', groupTitle: 'Checkout QA', groupColor: 'orange', tabCount: 1, lifecycle: 'ephemeral', status: 'waiting', tabs: [] },
];
const approvals = [
  { requestId: 'r1', agentName: 'claude-review', toolName: 'form_input', domain: 'github.com', summary: 'Fill the comment box and submit it', detailPreview: 'fields: [{ ref: "ref_42", value: "LGTM after the rename" }]', riskTier: 'sensitive' },
  { requestId: 'r2', agentName: 'agy-research', toolName: 'navigate', domain: 'accounts.long-subdomain-name.example.org', summary: 'Open a site that no agent has used before', detailPreview: 'https://accounts.long-subdomain-name.example.org/oauth/authorize?client_id=preview&redirect_uri=https%3A%2F%2Fexample.org%2Fcallback', riskTier: 'interact' },
];
const auditLog = [
  { id: 'a3', ts: now - 4000, agentName: 'claude-review', tool: 'read_page', domain: 'github.com', riskTier: 'read', status: 'allowed', durationMs: 182 },
  { id: 'a2', ts: now - 9000, agentName: 'cursor-qa', tool: 'computer', domain: 'shop.example.com', riskTier: 'interact', status: 'allowed', durationMs: 640 },
  { id: 'a1', ts: now - 15000, agentName: 'agy-research', tool: 'javascript_tool', domain: 'news.example.org', riskTier: 'sensitive', status: 'denied', durationMs: 3 },
];
const securitySettings = {
  preset: 'smart_guard', protectSensitiveSites: true, allowFileUrls: false, confirmNewDomains: true, confirmJsExecution: true, confirmFileUpload: true,
  confirmNetworkBody: true, confirmNetworkMock: true, confirmStorageAccess: true, confirmWorkspaceRead: true, confirmAdoptTab: true, confirmDangerousClicks: true,
  confirmDomainTransition: true, enableInteractiveTabUi: false, allowedDomains: ['localhost', '127.0.0.1'], blockedDomains: ['*.example.net', 'example.com/admin'],
};
const base = {
  name: 'Not Simple MCP', version: '3.0.0', extensionId: 'preview',
  securitySettings, ownBlockedDomains: securitySettings.blockedDomains, lockedSettings: { switches: [], presets: [], blockedDomains: [] },
  soundSettings: { enabled: true, volume: 0.6 }, permissionMode: 'smart_guard', lifecycleSettings: { defaultLifecycle: 'auto', idleCollapseMinutes: 10 },
  workflows: [{ id: 'w1', name: 'checkout', stepCount: 12, startUrl: 'https://shop.example.com' }], activeRecordings: [],
  schedules: [
    { id: 's1', workflowId: 'w1', workflowName: 'checkout', intervalMinutes: 1440, dailyAt: '09:00', lastRunAt: now - 3_600_000, lastStatus: 'ok' },
    { id: 's2', workflowId: 'w1', workflowName: 'checkout', intervalMinutes: 30, paused: true, lastRunAt: now - 7_200_000, lastStatus: 'error: The page has no button "Pay"' },
  ],
  userscripts: [
    { id: 'u1', name: 'Hide cookie banners', enabled: true, matchesCurrentTab: true, matches: ['*://*/*'], runAt: 'document_idle', world: 'USER_SCRIPT', version: '1.0' },
    { id: 'u2', name: 'Dense GitHub diff', enabled: false, matchesCurrentTab: false, matches: ['https://github.com/*'], runAt: 'document_end', world: 'MAIN', version: '0.3' },
  ],
  userScriptsApiAvailable: true, managementPermissionGranted: false, nativeHostAllowed: false, activeTabId: 1, activeTabUrl: 'https://github.com/loudcrab/not-simple-mcp', lastUserPick: null,
  tracePillEnabled: false, traceSpanCount: 0, auditLog,
};
const bridge = (health, extra = {}) => ({
  health, detail: '', url: 'ws://127.0.0.1:18991/extension', hubVersion: '3.0.0', browserId: 'brw_7f3a', browserLabel: 'Chrome · Work', protocolVersion: 2, paired: true, pairing: null, nativeHost: { used: false, problem: '' }, ...extra,
});
const pairing = { code: '0123456789abcdef0123456789abcdef', expiresAt: now + 15 * 60_000 };
const online = { ...base, bridge: bridge('connected'), sessions, pendingApprovals: [] };
const off = (health, extra) => ({ ...base, bridge: bridge(health, extra), sessions: [], pendingApprovals: [] });
const STATES = {
  first: off('no-hub', { paired: false, pairing, hubVersion: '', detail: 'Nothing answers at 127.0.0.1:18991.' }),
  offline: off('no-hub', { detail: 'Nothing answers at 127.0.0.1:18991.' }),
  unpaired: off('unpaired', { pairing, detail: 'This browser is not paired with the hub.' }),
  unauthorized: off('unauthorized', { pairing, detail: 'The program on port 18991 did not prove that it is the hub this browser was paired with.' }),
  mismatch: off('version-mismatch', { detail: 'Another program or a hub of an older version answers at 127.0.0.1:18991.' }),
  online,
  approval: { ...online, pendingApprovals: approvals },
  update: { ...online, updateVersion: '3.1.0' },
  managed: {
    ...online,
    securitySettings: { ...securitySettings, blockedDomains: [...securitySettings.blockedDomains, 'mail.example.com', 'example.org/admin'] },
    lockedSettings: { switches: ['confirmJsExecution', 'confirmStorageAccess', 'allowFileUrls'], presets: ['autopilot'], blockedDomains: ['mail.example.com', 'example.org/admin'] },
  },
  native: { ...online, nativeHostAllowed: true, bridge: bridge('connected', { nativeHost: { used: true, problem: '' } }) },
  'native-failed': { ...online, nativeHostAllowed: true, bridge: bridge('connected', { nativeHost: { used: false, problem: 'Specified native messaging host not found.' } }) },
};

/** What the settings keep next to a language that is not built in. */
const packOf = (lang) => {
  const file = path.join(ROOT, 'shared/locales', `${path.basename(lang)}.json`);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
};
/** The window for a password asks for this. `site=http://…` shows the warning about a site without https, `over` the end without an answer. */
const form = (site) => ({ tabId: 1, documentId: 'd1', ref: 'ref_7', origin: site || 'https://accounts.example.com', agentName: 'claude-review', label: 'Password' });

const stub = ({ searchParams: query }) => `(() => {
  const state = ${JSON.stringify(STATES[query.get('state')] || (query.has('updated') ? STATES.unpaired : STATES.online))};
  const store = ${JSON.stringify({ nsmUiLang: query.get('lang') || 'en', nsmUiPack: packOf(query.get('lang') || 'en') })};
  if (${query.has('over')}) {
    const later = setInterval;
    window.setInterval = (fn) => later(fn, 50);
  }
  const reply = (msg) => {
    if (msg?.type === 'UI_GET_STATE') return state;
    if (msg?.type === 'UI_GET_PROTECTED_INPUT') {
      const isOver = ${query.has('over')} && window.wasAsked;
      window.wasAsked = true;
      return { form: isOver ? null : ${JSON.stringify(form(query.get('site')))} };
    }
    if (msg?.type === 'UI_GET_AUDIT_LOG') return { entries: state.auditLog, auditLog: state.auditLog };
    return { ok: true };
  };
  // tab=workflows opens that tab of the settings.
  addEventListener('load', () => document.querySelector('[data-tab="' + ${JSON.stringify(query.get('tab') || '')} + '"]')?.click());
  const maybeCb = (v, cb) => { if (typeof cb === 'function') { cb(v); return undefined; } return Promise.resolve(v); };
  const noopEvent = { addListener() {}, removeListener() {} };
  const listeners = [];
  window.__nsmPreviewSend = (msg) => listeners.forEach((fn) => fn(msg, {}, () => {}));
  window.chrome = {
    runtime: { id: 'preview', sendMessage: (m, cb) => maybeCb(reply(m), cb), getURL: (p) => location.origin + '/' + p, getManifest: () => ({ version: state.version }), openOptionsPage() {}, onMessage: { addListener: (fn) => listeners.push(fn), removeListener() {} }, lastError: undefined },
    storage: { local: { get: (k, cb) => maybeCb({ ...store }, cb), set: (v, cb) => { Object.assign(store, v); return maybeCb(undefined, cb); } }, onChanged: noopEvent },
    tabs: { query: (q, cb) => maybeCb([{ id: 1, windowId: 1, url: state.activeTabUrl }], cb), create() {}, sendMessage: () => Promise.resolve() },
    windows: { getCurrent: (cb) => maybeCb({ id: 1 }, cb) },
    sidePanel: { open: () => Promise.resolve() },
    permissions: { request: () => Promise.resolve(false), contains: () => Promise.resolve(false) },
  };
})();`;

const OVERLAY_PAGE = (stubJs) => `<!doctype html><html><head><meta charset="utf-8"><title>Overlay preview</title><script>${stubJs}</script>
<style>body{margin:0;font:16px Georgia,serif;background:#f4f1ea;color:#222}main{max-width:720px;margin:40px auto;padding:0 24px}p{line-height:1.6}</style></head>
<body><main><h1>Sample shop page</h1><p>Lorem ipsum text stands in for a real site under the overlay.</p><p>Second paragraph of page content.</p></main>
<script src="/shared/i18n.js"></script><script src="/content/agent-visual-indicator.js"></script>
<script>
const show = (which) => {
  const send = window.__nsmPreviewSend;
  send({ type: 'SHOW_AGENT_INDICATORS', label: 'claude-review', accentColor: '#1d9bf0' });
  if (which === 'ask') send({ type: 'TAB_UI_SHOW_ASK', requestId: 'a1', agentName: 'claude-review', title: 'Which plan should I pick?', description: 'Both plans fit the cart.', position: 'center', fields: [{ id: 'plan', type: 'radio', label: 'Plan', options: [{ label: 'Basic', value: 'basic' }, { label: 'Pro', value: 'pro' }] }, { id: 'note', type: 'text', label: 'Note' }] });
  if (which === 'perm') send({ type: 'SHOW_PERMISSION_PROMPT', requestId: 'p1', agentName: 'claude-review', toolName: 'form_input', domain: 'github.com', riskTier: 'sensitive', summary: 'Fill the comment box and submit it', detailPreview: 'fields: [{ ref: "ref_42", value: "LGTM" }]' });
  if (which === 'handoff') send({ type: 'TAB_UI_SHOW_HANDOFF', requestId: 'h1', agentName: 'claude-review', title: 'Sign in', instructions: 'Sign in with your account, then press Continue.' });
  if (which === 'dock') {
    send({ type: 'TAB_UI_SHOW_MOCK_SWITCHER', requestId: 'm1', agentName: 'cursor-qa', presets: [{ id: 'ok', label: 'Success' }, { id: 'empty', label: 'Empty cart' }, { id: 'err', label: 'Server error' }], activePresetId: 'empty', activeRoutesCount: 2 });
    send({ type: 'TAB_UI_SHOW_PROGRESS', requestId: 'g1', agentName: 'cursor-qa', title: 'Checkout QA', steps: [{ title: 'Open cart', status: 'done' }, { title: 'Apply coupon', status: 'in_progress' }, { title: 'Pay', status: 'pending' }], allowPause: true, allowSkip: true, allowCancel: true });
  }
};
setTimeout(() => show(new URLSearchParams(location.search).get('show') || 'ask'), 300);
</script></body></html>`;

http
  .createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const file = path.join(ROOT, decodeURIComponent(url.pathname === '/' ? '/popup.html' : url.pathname));
    if (url.pathname === '/overlay.html') {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }).end(OVERLAY_PAGE(stub(url)));
      return;
    }
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end('not found');
      return;
    }
    const ext = path.extname(file);
    let body = fs.readFileSync(file);
    if (ext === '.html') {
      body = body.toString('utf8').replace('<head>', `<head><script>${stub(url)}</script>`);
    }
    res.writeHead(200, { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
  })
  .listen(PORT, '127.0.0.1', () => console.log(`ui preview: http://127.0.0.1:${PORT}/popup.html?state=${Object.keys(STATES).join('|')}&lang=en|ru|de…, also approval.html, protected-input.html, options.html, sidepanel.html`));
