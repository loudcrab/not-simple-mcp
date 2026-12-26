import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { holdSecret, pageIn, releaseSecret } from '../extension-src/background/page-marks.ts';
import { stopCalls, stoppedByUser } from '../extension-src/background/running-call.ts';
import {
  CORE_SIGNATURE_SPECS,
  CORE_TS_SIGNATURES,
  EXAMPLE_SCRIPT,
  formatToolSignature,
  TOOL_RETURN_TYPES,
} from '../mcp-server/src/code-mode.ts';
import { runSandboxedScript } from '../mcp-server/src/sandbox.ts';
import { MCP_TOOLS } from '../protocol/json-schema.ts';
import { TOOLS, type ToolName } from '../protocol/tools/index.ts';
import { openBrowser } from './sites.ts';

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
function assertMatchesReturnType(tool: string, typeExpr: string, value: unknown, path = tool) {
  const expr = typeExpr.trim();
  if (expr === 'unknown') return;
  if (expr === 'object') {
    assert.ok(value && typeof value === 'object', `${path}: expected object, got ${typeof value}`);
    return;
  }
  if (expr.endsWith('[]')) {
    assert.ok(Array.isArray(value), `${path}: expected array, got ${typeof value}`);
    const elemType = expr.slice(0, -2);
    if (value.length > 0) assertMatchesReturnType(tool, elemType, value[0], `${path}[0]`);
    return;
  }
  if (expr.startsWith('{') && expr.endsWith('}')) {
    assert.ok(value && typeof value === 'object' && !Array.isArray(value), `${path}: expected plain object`);
    const record = value as Record<string, unknown>;
    for (const entry of splitTopLevel(expr.slice(1, -1))) {
      const colon = entry.indexOf(':');
      assert.ok(colon > 0, `Invalid return type entry '${entry}' in ${tool}`);
      const rawKey = entry.slice(0, colon).trim();
      const fieldType = entry.slice(colon + 1).trim();
      const optional = rawKey.endsWith('?');
      const key = optional ? rawKey.slice(0, -1) : rawKey;
      if (!(key in record) || record[key] === undefined) {
        assert.ok(optional, `${path}.${key} is documented as required in TOOL_RETURN_TYPES.${tool}, but missing from live response: ${JSON.stringify(Object.keys(record))}`);
        continue;
      }
      assertMatchesReturnType(tool, fieldType, record[key], `${path}.${key}`);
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
    assert.ok(matches, `${path}: value ${JSON.stringify(value)} does not match ${expr}`);
    return;
  }
  assert.equal(typeof value, expr, `${path}: expected ${expr}, got ${typeof value} (${JSON.stringify(value)})`);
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

  test('documented return types match live extension handler outputs and EXAMPLE_SCRIPT runs end-to-end', async () => {
    const html = `<!doctype html><html><head><title>Live Main Test</title></head><body>
      <main>
        <h1>Demo App</h1>
        <p id="status">Clicks: 0</p>
        <button id="btn" type="button" onclick="window.__c=(window.__c||0)+1;document.getElementById('status').textContent='Clicks: '+window.__c;">Click Me</button>
        <form id="f"><label for="name">Name</label><input id="name" name="name" type="text"></form>
      </main>
    </body></html>`;

    const env = openBrowser({
      sites: (url) => (url.startsWith('http://127.0.0.1:19401') ? html : undefined),
      debug: async (method, params, tabId) => {
        if (method === 'Page.navigate' && typeof params.url === 'string') {
          await env.fake.tabs.update(tabId, { url: params.url });
          return {};
        }
        if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { zoom: 1 } };
        if (method === 'Runtime.evaluate') {
          const expr = String(params.expression ?? '');
          if (expr.includes('document.title')) return { result: { type: 'string', value: 'Live Main Test' } };
          return { result: { type: 'number', value: 42 } };
        }
        if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased') {
          // Trigger click on #btn in the jsdom page so EXAMPLE_SCRIPT exercises the real click loop.
          const btn = env.pageOf(tabId)?.document.getElementById('btn') as HTMLButtonElement | null;
          btn?.click();
        }
        return {};
      },
      answer: () => 'allow_once',
    });
    await env.permissions.saveSettings({ preset: 'autopilot', allowedDomains: ['127.0.0.1'] });

    // Give elements a non-zero bounding box so find/computer/read_page see them as visible.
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

    // 2. Verify live return shapes of all core tools + key documented tools against TOOL_RETURN_TYPES.
    const checked: [ToolName, unknown][] = [];
    const ctx = (await callTool('s_shapes', 'tabs_context_mcp', { createIfEmpty: true, lifecycle: 'ephemeral' })) as {
      tabs: { tabId: number }[];
    };
    checked.push(['tabs_context_mcp', ctx]);
    const tabId = ctx.tabs[0].tabId;

    const created = await callTool('s_shapes', 'tabs_create_mcp', { url: 'http://127.0.0.1:19401/' });
    ensureRects((created as { createdTabId: number }).createdTabId);
    checked.push(['tabs_create_mcp', created]);

    const nav = await callTool('s_shapes', 'navigate', { tabId, url: 'http://127.0.0.1:19401/' });
    checked.push(['navigate', nav]);

    const read = await callTool('s_shapes', 'read_page', { tabId });
    checked.push(['read_page', read]);

    const found = (await callTool('s_shapes', 'find', { tabId, query: 'Click Me' })) as {
      matches: { ref: string }[];
    };
    checked.push(['find', found]);

    const text = await callTool('s_shapes', 'get_page_text', { tabId });
    checked.push(['get_page_text', text]);

    const waited = await callTool('s_shapes', 'wait_for', { tabId, text: 'Demo App', timeoutMs: 1000 });
    checked.push(['wait_for', waited]);

    const filled = await callTool('s_shapes', 'form_input', { tabId, fields: [{ selector: '#name', value: 'Alice' }] });
    checked.push(['form_input', filled]);

    const clicked = await callTool('s_shapes', 'computer', { tabId, action: 'left_click', ref: found.matches[0].ref });
    checked.push(['computer', clicked]);

    const md = await callTool('s_shapes', 'extract_markdown', { tabId });
    checked.push(['extract_markdown', md]);

    const audit = await callTool('s_shapes', 'a11y_seo_audit', { tabId });
    checked.push(['a11y_seo_audit', audit]);

    const inspected = await callTool('s_shapes', 'inspect_element', { tabId, selector: '#btn' });
    checked.push(['inspect_element', inspected]);

    const jsRes = await callTool('s_shapes', 'javascript_tool', { tabId, text: 'return 42;' });
    checked.push(['javascript_tool', jsRes]);

    const cons = await callTool('s_shapes', 'read_console_messages', { tabId });
    checked.push(['read_console_messages', cons]);

    const net = await callTool('s_shapes', 'read_network_requests', { tabId });
    checked.push(['read_network_requests', net]);

    const batch = await callTool('s_shapes', 'browser_batch', {
      tabId,
      steps: [{ tool: 'get_page_text', arguments: {} }],
    });
    checked.push(['browser_batch', batch]);

    const closed = await callTool('s_shapes', 'tabs_manage_mcp', { action: 'close_group' });
    checked.push(['tabs_manage_mcp', closed]);

    for (const [name, live] of checked) {
      const spec = TOOL_RETURN_TYPES[name];
      assert.ok(spec, `Missing TOOL_RETURN_TYPES entry for ${name}`);
      assertMatchesReturnType(name, spec, live);
    }
    // Guarantee every tool in CORE_SIGNATURE_SPECS was checked live.
    const checkedNames = new Set(checked.map(([n]) => n));
    for (const { name } of CORE_SIGNATURE_SPECS) {
      assert.ok(checkedNames.has(name), `Core tool '${name}' was not checked against a live handler`);
    }
  });
});

describe('code mode security invariants through the real extension dispatcher', () => {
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

    // 1. Blocked browser scheme, default bank blocklist, and user blockedDomains all fail.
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

    // 2. Session A cannot read or act on Session B's tab.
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

    // Reverse invariant: after run_script executes javascript_tool on a document, protected_input refuses that document.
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

    // 1. User denies javascript_tool -> hard stop even with try/catch.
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

    // 2. User allows javascript_tool -> succeeds through normal prompt.
    decision = 'allow_once';
    const allowed = await runSandboxedScript(
      'sess_perm',
      `return await nsm.javascript_tool({ tabId: ${tabId}, text: 'return 1;' });`,
      callTool
    );
    assert.equal(allowed.ok, true, allowed.ok ? '' : allowed.error);

    // 3. Emergency Stop while a tool is running hard-stops the script even inside try/catch.
    let postStopCalled = false;
    const stopEnv = openBrowser({
      sites: () => '<title>Slow</title><p>Body</p>',
      debug: (method) => {
        if (method === 'Runtime.evaluate') {
          return new Promise((resolve) => setTimeout(() => resolve({ result: { type: 'string', value: 'late' } }), 400));
        }
        return { cssVisualViewport: { zoom: 1 } };
      },
      answer: () => 'allow_once',
    });
    await stopEnv.permissions.saveSettings({ preset: 'autopilot', allowedDomains: ['app.example'] });
    const stopTab = await stopEnv.openTab('https://app.example/', 'sess_stop');
    setTimeout(() => stopCalls(stoppedByUser(), 'sess_stop'), 40);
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
});
