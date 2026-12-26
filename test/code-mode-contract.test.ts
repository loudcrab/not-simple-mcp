import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { WebSocket } from '../mcp-server/test/hub-helpers.ts';
import { redactSecrets } from '../extension-src/background/cdp/secrets.ts';
import { holdSecret, pageIn, releaseSecret } from '../extension-src/background/page-marks.ts';
import { stopCalls, stoppedByUser } from '../extension-src/background/running-call.ts';
import { hideMembers } from '../extension-src/shared/sensitive.ts';
import {
  CORE_SIGNATURE_SPECS,
  CORE_TS_SIGNATURES,
  EXAMPLE_SCRIPT,
  formatToolSignature,
  TOOL_RETURN_TYPES,
} from '../mcp-server/src/code-mode.ts';
import { NotSimpleMcpCoordinator } from '../mcp-server/src/hub.ts';
import { RpcServer } from '../mcp-server/src/rpc.ts';
import { runSandboxedScript } from '../mcp-server/src/sandbox.ts';
import { MCP_TOOLS } from '../protocol/json-schema.ts';
import { TOOLS, type ToolName } from '../protocol/tools/index.ts';
import { installCanvas, Screen } from './screen.ts';
import { openBrowser } from './sites.ts';

installCanvas();
const screen = new Screen();
const SERP_DDG = fs.readFileSync(path.join(import.meta.dirname, 'serp', 'duckduckgo.html'), 'utf8');
const TINY_PNG = Buffer.from(screen.capture({})).toString('base64');

/** Split a top-level comma-separated TypeScript object body `{a:string, b?:{x:number}}`. */
function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '{' || ch === '[' || ch === '(') depth++;
    else if (ch === '}' || ch === ']' || ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(body.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = body.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

/** Verify a runtime tool response matches every required field and nested type in a TS return-type string. */
function assertMatchesReturnType(tool: string, typeExpr: string, value: unknown, pathAt = tool) {
  const expr = typeExpr.trim();
  if (expr === 'unknown') return;
  if (expr === 'object') {
    assert.ok(value && typeof value === 'object', `${pathAt}: expected object, got ${typeof value}`);
    return;
  }
  if (expr.endsWith('[]')) {
    assert.ok(Array.isArray(value), `${pathAt}: expected array, got ${typeof value}`);
    const elemType = expr.slice(0, -2);
    if (value.length > 0) assertMatchesReturnType(tool, elemType, value[0], `${pathAt}[0]`);
    return;
  }
  if (expr.startsWith('{') && expr.endsWith('}')) {
    assert.ok(value && typeof value === 'object' && !Array.isArray(value), `${pathAt}: expected plain object`);
    const record = value as Record<string, unknown>;
    for (const entry of splitTopLevel(expr.slice(1, -1))) {
      const colon = entry.indexOf(':');
      assert.ok(colon > 0, `Invalid return type entry '${entry}' in ${tool}`);
      const rawKey = entry.slice(0, colon).trim();
      const fieldType = entry.slice(colon + 1).trim();
      const optional = rawKey.endsWith('?');
      const key = optional ? rawKey.slice(0, -1) : rawKey;
      if (!(key in record) || record[key] === undefined) {
        assert.ok(
          optional,
          `${pathAt}.${key} is documented as required in TOOL_RETURN_TYPES.${tool}, but missing from live response: ${JSON.stringify(Object.keys(record))}`
        );
        continue;
      }
      assertMatchesReturnType(tool, fieldType, record[key], `${pathAt}.${key}`);
    }
    return;
  }
  if (expr.includes('|')) {
    const alts = expr.split('|').map((s) => s.trim());
    const matches = alts.some((alt) => {
      if (alt === 'null') return value === null;
      if (alt.startsWith('"') && alt.endsWith('"')) return value === JSON.parse(alt);
      if (alt === 'string' || alt === 'number' || alt === 'boolean') return typeof value === alt;
      return false;
    });
    assert.ok(matches, `${pathAt}: value ${JSON.stringify(value)} does not match ${expr}`);
    return;
  }
  assert.equal(typeof value, expr, `${pathAt}: expected ${expr}, got ${typeof value} (${JSON.stringify(value)})`);
}

async function freeLocalPort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = (srv.address() as { port: number }).port;
      srv.close(() => resolve(p));
    });
  });
}

describe('code mode signature and return-shape drift checks', () => {
  test('CORE_SIGNATURE_SPECS and TOOL_RETURN_TYPES match MCP_TOOLS parameters and required fields', () => {
    const byName = new Map(MCP_TOOLS.map((t) => [t.name, t]));
    for (const name of Object.keys(TOOL_RETURN_TYPES)) {
      assert.ok(name in TOOLS, `TOOL_RETURN_TYPES names unknown tool '${name}'`);
      assert.ok(byName.has(name), `TOOL_RETURN_TYPES tool '${name}' missing from MCP_TOOLS`);
    }
    for (const { name, params } of CORE_SIGNATURE_SPECS) {
      const schema = byName.get(name);
      assert.ok(schema, `CORE_SIGNATURE_SPECS names unknown tool '${name}'`);
      assert.ok(TOOL_RETURN_TYPES[name], `Core tool '${name}' must declare a verified return type`);
      const props = schema.inputSchema.properties;
      for (const param of params) {
        assert.ok(param in props, `CORE_SIGNATURE_SPECS.${name} lists unknown param '${param}'`);
      }
      for (const req of schema.inputSchema.required ?? []) {
        assert.ok(params.includes(req), `CORE_SIGNATURE_SPECS.${name} omits required param '${req}'`);
      }
    }
    for (const tool of MCP_TOOLS) {
      const sig = formatToolSignature(tool);
      assert.ok(sig.startsWith(`${tool.name}({`), sig);
    }
    assert.equal(CORE_TS_SIGNATURES.split('\n').length, CORE_SIGNATURE_SPECS.length);
  });

  test('all 24 documented return types match live handler outputs and EXAMPLE_SCRIPT runs end-to-end', async () => {
    const html = `<!doctype html><html><head><title>Live Main Test</title></head><body>
      <main>
        <h1>Demo App</h1>
        <p id="status">Clicks: 0</p>
        <button id="btn" type="button">Click Me</button>
        <form id="f"><label for="name">Name</label><input id="name" name="name" type="text"></form>
      </main>
    </body></html>`;

    const env = openBrowser({
      sites: (url) => {
        if (/duckduckgo|search/.test(url)) return SERP_DDG;
        if (url === 'about:blank') return undefined;
        return html;
      },
      debug: async (method, params, tabId) => {
        if (method === 'Page.navigate' && typeof params.url === 'string') {
          await env.fake.tabs.update(tabId, { url: params.url });
          return {};
        }
        if (method === 'Page.getLayoutMetrics') return screen.layoutMetrics();
        if (method === 'Page.captureScreenshot') return { data: TINY_PNG };
        if (method === 'Network.getResponseBody') return { body: '{"ok":true}', base64Encoded: false };
        if (method === 'Runtime.evaluate') {
          const expr = String(params.expression ?? '');
          if (expr.includes('document.title')) return { result: { type: 'string', value: 'Live Main Test' } };
          return { result: { type: 'number', value: 42 } };
        }
        if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased') {
          const btn = env.pageOf(tabId)?.document.getElementById('btn') as HTMLButtonElement | null;
          btn?.click();
        }
        return {};
      },
      answer: () => 'allow_once',
    });
    await env.permissions.saveSettings({ preset: 'autopilot', allowedDomains: ['example.com', 'duckduckgo.com'] });

    const origPageOf = env.pageOf.bind(env);
    const ensureRects = (tabId: number) => {
      const page = origPageOf(tabId);
      if (page) {
        page.window.Element.prototype.getBoundingClientRect = () => new page.window.DOMRect(10, 10, 120, 36);
        const btn = page.document.getElementById('btn') as (HTMLButtonElement & { __wired?: boolean }) | null;
        if (btn && !btn.__wired) {
          btn.__wired = true;
          let count = 0;
          btn.addEventListener('click', () => {
            count++;
            const status = page.document.getElementById('status');
            if (status) status.textContent = `Clicks: ${count}`;
          });
        }
      }
    };

    const callTool = async (sessionId: string, tool: string, args: Record<string, unknown>) => {
      const res = await env.executor.executeTool(sessionId, tool, args);
      if (tool === 'navigate' && typeof (res as { tabId?: number }).tabId === 'number') {
        ensureRects((res as { tabId: number }).tabId);
      }
      return res;
    };

    // 1. Run EXAMPLE_SCRIPT verbatim from run_script's description against real extension handlers.
    const exampleOut = await runSandboxedScript('s_example', EXAMPLE_SCRIPT, callTool);
    assert.equal(exampleOut.ok, true, exampleOut.ok ? '' : exampleOut.error);
    if (exampleOut.ok) assert.deepEqual(exampleOut.result, { reached: true });

    // 2. Verify live return shapes of ALL 24 entries in TOOL_RETURN_TYPES.
    const checked: [ToolName, unknown][] = [];
    const ctx = (await callTool('s_shapes', 'tabs_context_mcp', { createIfEmpty: true, lifecycle: 'ephemeral' })) as {
      tabs: { tabId: number }[];
    };
    checked.push(['tabs_context_mcp', ctx]);
    const tabId = ctx.tabs[0].tabId;

    const created = await callTool('s_shapes', 'tabs_create_mcp', { url: 'https://example.com/' });
    ensureRects((created as { createdTabId: number }).createdTabId);
    checked.push(['tabs_create_mcp', created]);

    const nav = await callTool('s_shapes', 'navigate', { tabId, url: 'https://example.com/' });
    checked.push(['navigate', nav]);

    checked.push(['read_page', await callTool('s_shapes', 'read_page', { tabId })]);

    const found = (await callTool('s_shapes', 'find', { tabId, query: 'Click Me' })) as {
      matches: { ref: string }[];
    };
    checked.push(['find', found]);

    checked.push(['smart_act', await callTool('s_shapes', 'smart_act', { tabId, instruction: 'click Click Me' })]);
    checked.push(['get_page_text', await callTool('s_shapes', 'get_page_text', { tabId })]);
    checked.push(['wait_for', await callTool('s_shapes', 'wait_for', { tabId, text: 'Demo App', timeoutMs: 1000 })]);
    checked.push(['form_input', await callTool('s_shapes', 'form_input', { tabId, fields: [{ selector: '#name', value: 'Alice' }] })]);
    checked.push(['computer', await callTool('s_shapes', 'computer', { tabId, action: 'left_click', ref: found.matches[0].ref })]);
    checked.push(['extract_markdown', await callTool('s_shapes', 'extract_markdown', { tabId })]);
    checked.push(['parallel_extract', await callTool('s_shapes', 'parallel_extract', { urls: ['https://example.com/a'] })]);
    checked.push(['web_search', await callTool('s_shapes', 'web_search', { query: 'browser automation', openTopN: 1 })]);
    checked.push(['handle_dialog', await callTool('s_shapes', 'handle_dialog', { tabId, action: 'get_last' })]);
    checked.push(['capture_page', await callTool('s_shapes', 'capture_page', { tabId, mode: 'fullpage_screenshot' })]);
    checked.push(['a11y_seo_audit', await callTool('s_shapes', 'a11y_seo_audit', { tabId })]);
    checked.push(['inspect_element', await callTool('s_shapes', 'inspect_element', { tabId, selector: '#btn' })]);
    checked.push(['javascript_tool', await callTool('s_shapes', 'javascript_tool', { tabId, text: 'return 42;' })]);
    checked.push(['read_console_messages', await callTool('s_shapes', 'read_console_messages', { tabId })]);

    // Seed one network request on tabId so read_network_body exercises real CDP metadata + body retrieval.
    await env.emit(tabId, 'Network.requestWillBeSent', {
      requestId: 'req_1',
      request: { url: 'https://example.com/api', method: 'GET', headers: {} },
      type: 'Fetch',
      timestamp: 1,
    });
    await env.emit(tabId, 'Network.responseReceived', {
      requestId: 'req_1',
      response: { url: 'https://example.com/api', status: 200, mimeType: 'application/json', headers: {} },
    });
    checked.push(['read_network_requests', await callTool('s_shapes', 'read_network_requests', { tabId })]);
    checked.push(['read_network_body', await callTool('s_shapes', 'read_network_body', { tabId, requestId: 'req_1' })]);

    checked.push([
      'browser_batch',
      await callTool('s_shapes', 'browser_batch', { tabId, steps: [{ tool: 'get_page_text', arguments: {} }] }),
    ]);
    checked.push(['tabs_manage_mcp', await callTool('s_shapes', 'tabs_manage_mcp', { action: 'close_group' })]);

    // Verify hub-scoped browser_targets against a real coordinator + mock browser connection.
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'nsm-targets-'));
    fs.mkdirSync(path.join(tmpHome, '.not-simple-mcp'), { recursive: true });
    fs.writeFileSync(path.join(tmpHome, '.not-simple-mcp', 'bridge-token'), 'a'.repeat(32));
    const origHome = process.env.HOME;
    const origUp = process.env.USERPROFILE;
    process.env.HOME = tmpHome;
    process.env.USERPROFILE = tmpHome;
    const hubPort = await freeLocalPort();
    const coord = new NotSimpleMcpCoordinator(hubPort);
    let ws: WebSocket | null = null;
    try {
      await coord.start();
      ws = new WebSocket(`ws://127.0.0.1:${hubPort}/extension`, {
        origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop',
      });
      await new Promise<void>((res, rej) => {
        ws!.once('open', () => res());
        ws!.once('error', rej);
      });
      ws.send(JSON.stringify({ type: 'HELLO_EXTENSION', name: 'not-simple-mcp', version: '2.4.0', browserId: 'brw_live', browserLabel: 'Test Chrome' }));
      await new Promise((r) => setTimeout(r, 80));
      checked.push(['browser_targets', await coord.callExtensionTool('s_shapes', 'browser_targets', { action: 'list' })]);
    } finally {
      ws?.close();
      await coord.close();
      process.env.HOME = origHome;
      process.env.USERPROFILE = origUp;
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }

    for (const [name, live] of checked) {
      const spec = TOOL_RETURN_TYPES[name];
      assert.ok(spec, `Missing TOOL_RETURN_TYPES entry for ${name}`);
      assertMatchesReturnType(name, spec, live);
    }

    // Guarantee EVERY SINGLE entry in TOOL_RETURN_TYPES (all 24) and CORE_SIGNATURE_SPECS was checked live.
    const checkedNames = new Set(checked.map(([n]) => n));
    assert.deepEqual([...checkedNames].sort(), Object.keys(TOOL_RETURN_TYPES).sort());
    for (const { name } of CORE_SIGNATURE_SPECS) {
      assert.ok(checkedNames.has(name), `Core tool '${name}' was not checked against a live handler`);
    }
  });
});

describe('code mode security invariants and screenshot session fallback through the real extension dispatcher', () => {
  test('blocked sites and tab-group confinement cannot be bypassed from run_script', async () => {
    const env = openBrowser({
      sites: (url) => `<title>${url}</title><p>ok</p>`,
      answer: () => 'allow_once',
    });
    await env.permissions.saveSettings({
      preset: 'smart_guard',
      allowedDomains: ['app.example'],
      blockedDomains: ['secret.internal'],
    });
    const tabA = await env.openTab('https://app.example/', 'sess_a');
    const tabB = await env.openTab('https://app.example/', 'sess_b');
    const callTool = (s: string, tool: string, args: Record<string, unknown>) => env.executor.executeTool(s, tool, args);

    for (const badUrl of ['chrome://settings', 'https://online.sberbank.ru/', 'https://secret.internal/admin']) {
      const out = await runSandboxedScript(
        'sess_a',
        `await nsm.navigate({ tabId: ${tabA}, url: ${JSON.stringify(badUrl)} }); return 'escaped';`,
        callTool
      );
      assert.equal(out.ok, false, `Expected ${badUrl} to be blocked`);
      if (!out.ok) {
        assert.equal(out.errorName, 'SecurityBlockedError');
        assert.equal(out.failedStep?.tool, 'navigate');
      }
    }

    const crossTab = await runSandboxedScript(
      'sess_a',
      `return await nsm.get_page_text({ tabId: ${tabB} });`,
      callTool
    );
    assert.equal(crossTab.ok, false);
    if (!crossTab.ok) {
      assert.equal(crossTab.errorName, 'TabConfinementError');
      assert.equal(crossTab.failedStep?.tool, 'get_page_text');
    }
  });

  test('protected_input page forbids javascript_tool and storage_manager inside run_script, and agent code forbids protected_input', async () => {
    const env = openBrowser({
      sites: () => '<title>Login</title><input id="pw" type="password">',
      debug: (method) => (method === 'Runtime.evaluate' ? { result: { type: 'string', value: 'ran' } } : { cssVisualViewport: { zoom: 1 } }),
      answer: () => 'allow_once',
    });
    await env.permissions.saveSettings({ preset: 'autopilot', allowedDomains: ['bank.example'] });
    const tabId = await env.openTab('https://bank.example/login', 'sess_sec');
    await env.showPage(tabId, 'https://bank.example/login', 'doc-secret-1');
    const callTool = (s: string, tool: string, args: Record<string, unknown>) => env.executor.executeTool(s, tool, args);

    const mark = await pageIn(tabId);
    assert.ok(mark);
    holdSecret(mark);
    try {
      const jsBlocked = await runSandboxedScript(
        'sess_sec',
        `return await nsm.javascript_tool({ tabId: ${tabId}, text: 'return document.cookie;' });`,
        callTool
      );
      assert.equal(jsBlocked.ok, false);
      if (!jsBlocked.ok) {
        assert.equal(jsBlocked.errorName, 'SecurityBlockedError');
        assert.match(jsBlocked.error, /holds a value the person typed/);
      }

      const storageBlocked = await runSandboxedScript(
        'sess_sec',
        `return await nsm.storage_manager({ tabId: ${tabId}, action: 'get_cookies' });`,
        callTool
      );
      assert.equal(storageBlocked.ok, false);
      if (!storageBlocked.ok) {
        assert.equal(storageBlocked.errorName, 'SecurityBlockedError');
      }
    } finally {
      releaseSecret(mark);
    }

    await env.showPage(tabId, 'https://bank.example/login', 'doc-tainted-2');
    const tainted = await runSandboxedScript(
      'sess_sec',
      `
        await nsm.javascript_tool({ tabId: ${tabId}, text: 'return 1;' });
        return await nsm.protected_input({ tabId: ${tabId}, selector: '#pw' });
      `,
      callTool
    );
    assert.equal(tainted.ok, false);
    if (!tainted.ok) {
      assert.equal(tainted.errorName, 'SecurityBlockedError');
      assert.equal(tainted.failedStep?.step, 2);
      assert.equal(tainted.failedStep?.tool, 'protected_input');
    }
  });

  test('javascript_tool triggers permission prompt; human deny and Emergency Stop hard-stop run_script even inside try/catch', async () => {
    let decision: 'allow_once' | 'deny' = 'deny';
    let afterDeniedCalled = false;
    const env = openBrowser({
      sites: () => '<title>App</title><p>Hello</p>',
      debug: (method) => (method === 'Runtime.evaluate' ? { result: { type: 'string', value: 'ok' } } : { cssVisualViewport: { zoom: 1 } }),
      answer: () => decision,
    });
    await env.permissions.saveSettings({ preset: 'smart_guard', allowedDomains: ['app.example'] });
    const tabId = await env.openTab('https://app.example/', 'sess_perm');
    const callTool = (s: string, tool: string, args: Record<string, unknown>) => {
      if (tool === 'get_page_text' && decision === 'deny') afterDeniedCalled = true;
      return env.executor.executeTool(s, tool, args);
    };

    const denied = await runSandboxedScript(
      'sess_perm',
      `
        try {
          await nsm.javascript_tool({ tabId: ${tabId}, text: 'return 1;' });
        } catch (e) {
          return await nsm.get_page_text({ tabId: ${tabId} });
        }
        return 'ok';
      `,
      callTool
    );
    assert.equal(denied.ok, false);
    if (!denied.ok) {
      assert.equal(denied.errorName, 'PermissionDeniedError');
      assert.equal(denied.failedStep?.tool, 'javascript_tool');
    }
    assert.ok(env.questions.some((q) => q.toolName === 'javascript_tool'));
    assert.equal(afterDeniedCalled, false);

    decision = 'allow_once';
    const allowed = await runSandboxedScript(
      'sess_perm',
      `return await nsm.javascript_tool({ tabId: ${tabId}, text: 'return 1;' });`,
      callTool
    );
    assert.equal(allowed.ok, true, allowed.ok ? '' : allowed.error);

    let postStopCalled = false;
    const stopEnv = openBrowser({
      sites: () => '<title>Slow</title><p>Body</p>',
      debug: (method) => {
        if (method === 'Runtime.evaluate') {
          setTimeout(() => stopCalls(stoppedByUser(), 'sess_stop'), 20);
          return new Promise((resolve) => setTimeout(() => resolve({ result: { type: 'string', value: 'late' } }), 400));
        }
        return screen.layoutMetrics();
      },
      answer: () => 'allow_once',
    });
    await stopEnv.permissions.saveSettings({ preset: 'autopilot', allowedDomains: ['app.example'] });
    const stopTab = await stopEnv.openTab('https://app.example/', 'sess_stop');
    const stopped = await runSandboxedScript(
      'sess_stop',
      `
        try {
          await nsm.javascript_tool({ tabId: ${stopTab}, text: 'return 1;' });
        } catch (e) {
          await nsm.get_page_text({ tabId: ${stopTab} });
        }
        return 'continued';
      `,
      (s, tool, args) => {
        if (tool === 'get_page_text') postStopCalled = true;
        return stopEnv.executor.executeTool(s, tool, args);
      }
    );
    assert.equal(stopped.ok, false);
    if (!stopped.ok) {
      assert.equal(stopped.errorName, 'CancelledError');
      assert.equal(stopped.failedStep?.tool, 'javascript_tool');
    }
    assert.equal(postStopCalled, false);
  });

  test('human denial inside browser_batch and nested browser_batch (including depth 6) hard-stops run_script', async () => {
    for (const depth of [0, 1, 6]) {
      let afterDeniedCalled = false;
      const env = openBrowser({
        sites: () => '<title>App</title><p>Secret</p>',
        debug: (m) => (m === 'Runtime.evaluate' ? { result: { type: 'string', value: 'ok' } } : { cssVisualViewport: { zoom: 1 } }),
        answer: () => 'deny',
      });
      await env.permissions.saveSettings({ preset: 'smart_guard', allowedDomains: ['app.example'] });
      const sess = `sess_bd_${depth}`;
      const tabId = await env.openTab('https://app.example/', sess);
      let steps: unknown[] = [{ tool: 'javascript_tool', arguments: { text: 'return 1;' } }];
      for (let i = 0; i < depth; i++) {
        steps = [{ tool: 'browser_batch', arguments: { tabId, steps } }];
      }

      const out = await runSandboxedScript(
        sess,
        `
          try {
            await nsm.browser_batch({ tabId: ${tabId}, steps: ${JSON.stringify(steps)} });
          } catch (e) {
            return await nsm.get_page_text({ tabId: ${tabId} });
          }
          return await nsm.get_page_text({ tabId: ${tabId} });
        `,
        (s, tool, args) => {
          if (tool === 'get_page_text') afterDeniedCalled = true;
          return env.executor.executeTool(s, tool, args);
        }
      );
      assert.equal(out.ok, false, `depth=${depth}: script must hard-stop on batch denial`);
      if (!out.ok) assert.equal(out.errorName, 'PermissionDeniedError');
      assert.equal(afterDeniedCalled, false, `depth=${depth}: subsequent tool call ran after batch denial`);
    }
  });

  test('normal-mode extension secret redaction preserves main behavior for labels, queries, and tuple arrays', () => {
    assert.equal(
      redactSecrets('{"label":"Token","value":"USDC","decimals":6}'),
      '{"label":"Token","value":"USDC","decimals":6}'
    );
    assert.equal(
      redactSecrets('{"query":"session","value":"my-search"}'),
      '{"query":"session","value":"my-search"}'
    );
    assert.deepEqual(
      hideMembers({ pairs: [['token', 'BTC'], ['password', 'Enter your password'], ['session', 'Q4 planning']] }),
      { pairs: [['token', 'BTC'], ['password', 'Enter your password'], ['session', 'Q4 planning']] }
    );
    // Direct name/key/field/id siblings and secret keys remain redacted as in main.
    assert.equal(
      redactSecrets('{"name":"password","value":"MySecret123"}'),
      '{"name":"password","value":"[REDACTED]"}'
    );
    assert.deepEqual(hideMembers({ name: 'api_key', value: 'sk-123' }), { name: 'api_key', value: '[REDACTED]' });
  });

  test('screenshot without tabId resolves the active session tab through the real dispatcher', async () => {
    const env = openBrowser({
      sites: () => '<title>Demo</title><p>Hi</p>',
      debug: (m) => (m === 'Page.captureScreenshot' ? { data: TINY_PNG } : screen.layoutMetrics()),
      answer: () => 'allow_once',
    });
    await env.permissions.saveSettings({ preset: 'autopilot', allowedDomains: ['app.example'] });
    await env.openTab('https://app.example/', 'sess_shot');
    const rpc = new RpcServer((s, tool, args) => env.executor.executeTool(s, tool, args), { codeMode: true });
    const res = (await rpc.handle(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'screenshot', arguments: {} } },
      'sess_shot'
    )) as { result: { isError: boolean; content: { type: string; text?: string; data?: string }[] } };
    assert.equal(res.result.isError, false, `screenshot({}) failed: ${res.result.content[0]?.text}`);
    assert.equal(res.result.content[0].type, 'image');
  });
});
