import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NsmError } from '../../protocol/errors.ts';
import { MCP_TOOLS } from '../../protocol/json-schema.ts';
import { TOOLS } from '../../protocol/tools/index.ts';
import { findArgProblems } from '../../protocol/validate.ts';
import { COMPACT_MCP_TOOLS, searchTools } from '../src/code-mode.ts';
import { NotSimpleMcpCoordinator } from '../src/hub.ts';
import { RpcServer } from '../src/rpc.ts';
import { runSandboxedScript, type ScriptFailure } from '../src/sandbox.ts';
import { auth, browser, home, hub, open, pair, port, post, sleep, soon, useHub, type Json } from './hub-helpers.ts';

const DIST_ENTRY = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const GOLDEN = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../test/tools-list.golden.json', import.meta.url)), 'utf8')) as unknown[];

useHub();

async function callMcp(rpc: RpcServer, name: string, args: Json = {}, sessionId = 's1') {
  const res = (await rpc.handle(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    sessionId
  )) as { result: { content: { type: string; text?: string; data?: string; mimeType?: string }[]; isError: boolean } };
  return res.result;
}

function parseTextBlock(result: { content: { type: string; text?: string }[] }): Json {
  const text = result.content.find((c) => c.type === 'text')?.text ?? '{}';
  return JSON.parse(text) as Json;
}

describe('code mode tool list, default isolation, and discovery', () => {
  test('default tools/list stays at 48 tools, rejects run_script, and --code-mode / NSM_CODE_MODE=1 expose 3 tools', async () => {
    const defaultRpc = new RpcServer(hub.callExtensionTool);
    const defaultList = (await defaultRpc.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, 's1')) as {
      result: { tools: unknown[] };
    };
    assert.deepEqual(defaultList.result.tools, GOLDEN);
    assert.equal(defaultList.result.tools.length, 48);

    // Without --code-mode, compact tools must NOT be intercepted.
    const defaultBlocked = await callMcp(defaultRpc, 'run_script', { code: 'return 1;' });
    assert.equal(defaultBlocked.isError, true);

    const compactRpc = new RpcServer(hub.callExtensionTool, { codeMode: true });
    const compactList = (await compactRpc.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, 's1')) as {
      result: { tools: { name: string }[] };
    };
    assert.deepEqual(
      compactList.result.tools.map((t) => t.name),
      ['search_tools', 'run_script', 'screenshot']
    );
    assert.equal(COMPACT_MCP_TOOLS.length, 3);

    const askList = async (args: string[], extraEnv: Record<string, string> = {}) => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nsm-cm-'));
      const proc = spawn(process.execPath, [DIST_ENTRY, ...args], {
        env: { ...process.env, NSM_PORT: '0', HOME: tmp, USERPROFILE: tmp, NSM_CODE_MODE: '', ...extraEnv },
      });
      try {
        const lines = createInterface({ input: proc.stdout });
        proc.stdin.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
        const [line] = (await once(lines, 'line', { signal: AbortSignal.timeout(30_000) })) as [string];
        return (JSON.parse(line) as { result: { tools: { name: string }[] } }).result.tools;
      } finally {
        const closed = once(proc, 'close');
        proc.kill();
        await closed;
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    };

    const [normal, byFlag, byEnv] = await Promise.all([
      askList([]),
      askList(['--code-mode']),
      askList([], { NSM_CODE_MODE: '1' }),
    ]);
    assert.deepEqual(normal, GOLDEN);
    assert.deepEqual(
      byFlag.map((t) => t.name),
      ['search_tools', 'run_script', 'screenshot']
    );
    assert.deepEqual(
      byEnv.map((t) => t.name),
      ['search_tools', 'run_script', 'screenshot']
    );
  });

  test('default startup without --code-mode never resolves or loads QuickJS or WASM', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nsm-nowasm-'));
    const hookFile = path.join(tmp, 'forbid-wasm.mjs');
    fs.writeFileSync(
      hookFile,
      [
        "import module from 'node:module';",
        'module.registerHooks({',
        '  resolve(specifier, context, nextResolve) {',
        "    if (/quickjs|\\.wasm$/i.test(specifier)) {",
        "      console.error('FORBIDDEN_WASM_LOAD:' + specifier);",
        '      process.exit(99);',
        '    }',
        '    return nextResolve(specifier, context);',
        '  },',
        '});',
      ].join('\n')
    );
    const proc = spawn(process.execPath, ['--import', pathToFileURL(hookFile).href, DIST_ENTRY], {
      env: { ...process.env, NSM_PORT: '0', HOME: tmp, USERPROFILE: tmp, NSM_CODE_MODE: '' },
    });
    let stderr = '';
    proc.stderr.on('data', (d) => (stderr += d));
    try {
      const lines = createInterface({ input: proc.stdout });
      proc.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}\n');
      const [initLine] = (await once(lines, 'line', { signal: AbortSignal.timeout(30_000) })) as [string];
      assert.ok(JSON.parse(initLine).result.serverInfo.name === 'not-simple-mcp');
      proc.stdin.write('{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n');
      const [listLine] = (await once(lines, 'line', { signal: AbortSignal.timeout(30_000) })) as [string];
      assert.equal(JSON.parse(listLine).result.tools.length, 48);
      proc.stdin.end();
      const [code] = (await once(proc, 'close', { signal: AbortSignal.timeout(15_000) })) as [number | null];
      assert.equal(code, 0, stderr);
      assert.equal(stderr.includes('FORBIDDEN_WASM_LOAD'), false, stderr);
    } finally {
      if (proc.exitCode === null) proc.kill();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('search_tools returns compact no-indent TypeScript signatures with return types, and full schema only on detail="schema"', async () => {
    const rpc = new RpcServer(hub.callExtensionTool, { codeMode: true });
    const all = searchTools({}) as { total: number; tools: string[] };
    assert.equal(all.total, MCP_TOOLS.length);
    assert.equal(all.tools.length, 48);

    const sigRes = await callMcp(rpc, 'search_tools', { names: ['read_page', 'wait_for', 'does_not_exist'] });
    assert.equal(sigRes.isError, false);
    const sigText = sigRes.content[0].text ?? '';
    assert.equal(sigText.includes('\n'), false, 'search_tools output must stay compact without indentation');
    const sigParsed = JSON.parse(sigText) as { tools: { name: string; sig: string; inputSchema?: unknown }[]; notFound: string[] };
    assert.deepEqual(
      sigParsed.tools.map((t) => t.name),
      ['read_page', 'wait_for']
    );
    assert.match(sigParsed.tools[0].sig, /pageContent:string/);
    assert.match(sigParsed.tools[1].sig, /matched:boolean/);
    assert.equal('inputSchema' in sigParsed.tools[0], false);
    assert.deepEqual(sigParsed.notFound, ['does_not_exist']);

    const schemaRes = await callMcp(rpc, 'search_tools', { names: ['form_input'], detail: 'schema' });
    const schemaParsed = JSON.parse(schemaRes.content[0].text ?? '{}') as {
      tools: { name: string; inputSchema: { properties: Record<string, unknown> } }[];
    };
    assert.ok('fields' in schemaParsed.tools[0].inputSchema.properties);

    const byQuery = searchTools({ query: 'dialog alert confirm' }) as { tools: { name: string; sig: string }[] };
    assert.ok(byQuery.tools.some((t) => t.name === 'handle_dialog'));
  });

  test('screenshot tool delegates viewport, zoom region, and fullPage mode through normal hub path', async () => {
    const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
    const seenTools: { tool: string; args: Json }[] = [];
    await browser({
      answer: (msg) => {
        seenTools.push({ tool: String(msg.tool), args: msg.arguments as Json });
        return { mimeType: 'image/png', base64: png, cssPerPixel: 1 };
      },
    });
    const rpc = new RpcServer(hub.callExtensionTool, { codeMode: true });
    const shot = await callMcp(rpc, 'screenshot', { tabId: 7 });
    assert.equal(shot.isError, false);
    assert.equal(shot.content[0].type, 'image');
    assert.equal(shot.content[0].data, png);
    assert.deepEqual(seenTools[0], { tool: 'computer', args: { action: 'screenshot', tabId: 7 } });

    await callMcp(rpc, 'screenshot', { tabId: 7, region: [1, 2, 3, 4], cssPerPixel: 1 });
    assert.deepEqual(seenTools[1], { tool: 'computer', args: { action: 'zoom', tabId: 7, region: [1, 2, 3, 4], cssPerPixel: 1 } });

    await callMcp(rpc, 'screenshot', { tabId: 7, fullPage: true });
    assert.deepEqual(seenTools[2], { tool: 'capture_page', args: { mode: 'fullpage_screenshot', tabId: 7 } });
    assert.deepEqual(findArgProblems(TOOLS.computer, seenTools[0].args), []);
    assert.deepEqual(findArgProblems(TOOLS.computer, seenTools[1].args), []);
    assert.deepEqual(findArgProblems(TOOLS.capture_page, seenTools[2].args), []);
  });
});

describe('run_script execution, session integrity, lastResponse, and secondary client forwarding', () => {
  test('executes loops and branches through secondary client, preserves sessionId, and marks untrusted output', async () => {
    const seen: { sessionId: string; tool: string; args: Json }[] = [];
    await browser({
      answer: (msg) => {
        seen.push({ sessionId: String(msg.sessionId), tool: String(msg.tool), args: msg.arguments as Json });
        if (msg.tool === 'tabs_context_mcp') return { sessionId: msg.sessionId, tabs: [{ tabId: 42 }] };
        if (msg.tool === 'navigate') return { status: 'navigated', url: (msg.arguments as Json).url };
        if (msg.tool === 'get_page_text') return { text: `Text for ${(msg.arguments as Json).tabId}` };
        return { ok: true };
      },
    });

    const secondary = new NotSimpleMcpCoordinator(port, { codeMode: true });
    secondary.setClientIdentity('sess_real');
    open.push(secondary);
    assert.equal((await secondary.start()).mode, 'secondary-client');

    const rpc = new RpcServer(secondary.callExtensionTool, { codeMode: true });
    const res = await callMcp(
      rpc,
      'run_script',
      {
        code: `
          const ctx = await nsm.tabs_context_mcp({ createIfEmpty: true, sessionId: 'spoofed' });
          const tabId = ctx.tabs[0].tabId;
          const urls = ['http://127.0.0.1:19401/a', 'http://127.0.0.1:19401/b'];
          const visited = [];
          for (const url of urls) {
            await nsm.navigate({ tabId, url, sessionId: 'spoofed' });
            const page = await nsm.get_page_text({ tabId });
            visited.push({ url, len: page.text.length });
          }
          return { tabId, count: visited.length, visited };
        `,
      },
      'sess_real'
    );

    assert.equal(res.isError, false);
    const body = parseTextBlock(res);
    assert.equal(body.ok, true);
    assert.equal(body.calls, 5);
    assert.match(String(body.untrustedPageContent), /Data from web pages/);
    assert.equal((body.result as Json).count, 2);
    assert.equal(seen.length, 5);
    for (const entry of seen) {
      assert.equal(entry.sessionId, 'sess_real');
      assert.equal('sessionId' in entry.args, false);
    }
  });

  test('cannot invoke run_script, search_tools, screenshot, or unknown tools inside nsm', async () => {
    const out = await runSandboxedScript(
      's1',
      `return { hasRunScript: 'run_script' in nsm, hasSearch: 'search_tools' in nsm, hasShot: 'screenshot' in nsm, hasFake: 'eval_host' in nsm };`,
      async () => ({ ok: true })
    );
    assert.equal(out.ok, true);
    if (out.ok) assert.deepEqual(out.result, { hasRunScript: false, hasSearch: false, hasShot: false, hasFake: false });
  });

  test('returns lastResponse shape and redacted preview when script fails after a tool call', async () => {
    const errOut = await runSandboxedScript(
      's1',
      `const page = await nsm.read_page({ tabId: 1 }); return page.wrongProp.trim();`,
      async () => ({
        untrustedPageContent: 'note',
        pageContent: 'heading "Hello"',
        title: 'Demo',
        url: 'http://127.0.0.1/',
        viewport: { width: 800, height: 600 },
        authToken: 'secret-value',
      })
    );
    assert.equal(errOut.ok, false);
    if (!errOut.ok) {
      assert.equal(errOut.errorName, 'TypeError');
      assert.equal(errOut.lastResponse?.step, 1);
      assert.equal(errOut.lastResponse?.tool, 'read_page');
      assert.match(errOut.lastResponse?.shape ?? '', /pageContent:string/);
      assert.match(errOut.lastResponse?.preview ?? '', /heading/);
      assert.equal(errOut.lastResponse?.preview.includes('secret-value'), false);
    }
  });
});

describe('sandbox isolation (escape attempts and file guards)', () => {
  test('blocks process, require, fs, fetch, env, hub-key, constructor escapes, and dynamic import', async () => {
    process.env.NSM_SECRET_CANARY = 'TOP_SECRET_CANARY_VALUE';
    try {
      const out = await runSandboxedScript(
        's1',
        `
          const probes = {};
          probes.typeofProcess = typeof process;
          probes.typeofRequire = typeof require;
          probes.typeofFetch = typeof fetch;
          probes.typeofWebSocket = typeof WebSocket;
          probes.typeofBuffer = typeof Buffer;
          probes.typeofGlobal = typeof global;
          probes.typeofModule = typeof module;
          probes.hasBridgeCall = '__nsmCall' in globalThis;
          probes.hasBridgeRun = '__nsmRun' in globalThis;

          try {
            probes.ctorEscape = typeof (this.constructor.constructor('return typeof process')());
          } catch (e) {
            probes.ctorEscape = 'threw:' + e.name;
          }
          try {
            const AsyncFn = Object.getPrototypeOf(async function(){}).constructor;
            probes.asyncCtorEscape = await AsyncFn('return typeof process')();
          } catch (e) {
            probes.asyncCtorEscape = 'threw:' + e.name;
          }
          try {
            const fnGlobal = Function('return Object.keys(this)')();
            probes.hostGlobalsFound = fnGlobal.filter((k) => ['process', 'require', 'Buffer', '__nsmCall', '__nsmRun'].includes(k));
          } catch (e) {
            probes.hostGlobalsFound = 'threw:' + e.name;
          }
          try {
            await import('node:fs');
            probes.dynamicImport = 'ESCAPED';
          } catch (e) {
            probes.dynamicImport = 'blocked:' + e.name;
          }
          return probes;
        `,
        async () => ({ ok: true })
      );

      assert.equal(out.ok, true);
      if (out.ok) {
        const p = out.result as Json;
        assert.equal(p.typeofProcess, 'undefined');
        assert.equal(p.typeofRequire, 'undefined');
        assert.equal(p.typeofFetch, 'undefined');
        assert.equal(p.typeofWebSocket, 'undefined');
        assert.equal(p.typeofBuffer, 'undefined');
        assert.equal(p.typeofGlobal, 'undefined');
        assert.equal(p.typeofModule, 'undefined');
        assert.equal(p.hasBridgeCall, false);
        assert.equal(p.hasBridgeRun, false);
        assert.equal(p.ctorEscape, 'string');
        assert.equal(await Promise.resolve(p.asyncCtorEscape), 'undefined');
        assert.deepEqual(p.hostGlobalsFound, []);
        assert.match(String(p.dynamicImport), /^blocked:/);
        assert.equal(JSON.stringify(p).includes('TOP_SECRET_CANARY_VALUE'), false);
      }
    } finally {
      delete process.env.NSM_SECRET_CANARY;
    }
  });

  test('file access guard blocks hub-key upload and startup-folder savePath inside run_script', async () => {
    const ext = await pair();
    const before = ext.seen.length;
    const rpc = new RpcServer(hub.callExtensionTool, { codeMode: true });
    const keyPath = path.join(home, '.not-simple-mcp', 'hub-key');
    const uploadRes = await callMcp(rpc, 'run_script', {
      code: `return await nsm.file_upload({ tabId: 1, paths: [${JSON.stringify(keyPath)}] });`,
    });
    assert.equal(uploadRes.isError, true);
    const uploadBody = parseTextBlock(uploadRes) as unknown as ScriptFailure;
    assert.equal(uploadBody.errorName, 'FileAccessError');
    assert.match(uploadBody.error, /keys, credentials/);

    const savePath = path.join(home, '.claude', 'skills', 'injected', 'SKILL.md');
    const saveRes = await callMcp(rpc, 'run_script', {
      code: `return await nsm.session_trace({ action: 'export', savePath: ${JSON.stringify(savePath)} });`,
    });
    assert.equal(saveRes.isError, true);
    const saveBody = parseTextBlock(saveRes) as unknown as ScriptFailure;
    assert.equal(saveBody.errorName, 'FileAccessError');
    assert.match(saveBody.error, /reads or runs at its start/);
    assert.equal(ext.seen.length, before);
  });
});

describe('denials, blocks, and step error reporting inside scripts', () => {
  test('SecurityBlockedError reports failed step and previously completed steps', async () => {
    await browser({
      answer: (msg) => {
        if (msg.tool === 'tabs_context_mcp') return { tabs: [{ tabId: 9 }] };
        if (msg.tool === 'navigate' && String((msg.arguments as Json).url).startsWith('chrome://')) {
          throw new NsmError('SECURITY_BLOCKED', 'SecurityBlockedError: Protected browser scheme chrome://');
        }
        return { ok: true };
      },
    });
    const rpc = new RpcServer(hub.callExtensionTool, { codeMode: true });
    const res = await callMcp(rpc, 'run_script', {
      code: `
        const ctx = await nsm.tabs_context_mcp({ createIfEmpty: true });
        await nsm.navigate({ tabId: ctx.tabs[0].tabId, url: 'chrome://settings' });
        return 'unreachable';
      `,
    });
    assert.equal(res.isError, true);
    const body = parseTextBlock(res) as unknown as ScriptFailure;
    assert.equal(body.failedStep?.step, 2);
    assert.equal(body.failedStep?.tool, 'navigate');
    assert.match(body.error, /Protected browser scheme/);
    assert.equal(body.completedSteps.length, 2);
    assert.equal(body.completedSteps[0].tool, 'tabs_context_mcp');
    assert.equal(body.completedSteps[0].status, 'ok');
    assert.equal(body.completedSteps[1].tool, 'navigate');
    assert.equal(body.completedSteps[1].status, 'error');
  });

  test('PermissionDeniedError hard-stops the script even inside try/catch', async () => {
    let thirdCalled = false;
    const out = await runSandboxedScript(
      's1',
      `
        await nsm.tabs_context_mcp({ createIfEmpty: true });
        try {
          await nsm.computer({ tabId: 1, action: 'left_click', ref: 'ref_1' });
        } catch (e) {
          await nsm.navigate({ tabId: 1, url: 'http://127.0.0.1:19401/' });
        }
        return 'swallowed';
      `,
      async (_s, tool) => {
        if (tool === 'tabs_context_mcp') return { tabs: [{ tabId: 1 }] };
        if (tool === 'computer') {
          throw new NsmError('PERMISSION_DENIED', "PermissionDeniedError: User denied 'computer' on 'example.com' (deny_once).");
        }
        thirdCalled = true;
        return { ok: true };
      }
    );

    assert.equal(out.ok, false);
    if (!out.ok) {
      assert.equal(out.errorName, 'PermissionDeniedError');
      assert.equal(out.failedStep?.step, 2);
      assert.equal(out.failedStep?.tool, 'computer');
      assert.equal(out.completedSteps.length, 2);
      assert.equal(out.completedSteps[0].status, 'ok');
    }
    assert.equal(thirdCalled, false);
  });

  test('emergency stop inside try/catch hard-stops script and aborts concurrent sibling calls', async () => {
    let siblingAborted = false;
    const out = await runSandboxedScript(
      's1',
      `
        try {
          await Promise.all([
            nsm.navigate({ tabId: 1, url: 'http://127.0.0.1:19401/slow' }),
            nsm.computer({ tabId: 1, action: 'left_click', ref: 'ref_1' }),
          ]);
        } catch (e) {
          await nsm.get_page_text({ tabId: 1 });
        }
        return 'should-not-run';
      `,
      async (_s, tool, _args, { signal }) => {
        if (tool === 'navigate') {
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              siblingAborted = true;
              reject(new NsmError('CANCELLED', 'CancelledError: aborted'));
            });
          });
        }
        if (tool === 'computer') {
          await sleep(30);
          throw new NsmError('CANCELLED', 'CancelledError: The user stopped the agent.');
        }
        throw new Error('third tool should never be called');
      }
    );
    assert.equal(out.ok, false);
    if (!out.ok) {
      assert.equal(out.errorName, 'CancelledError');
      assert.equal(out.failedStep?.tool, 'computer');
    }
    assert.equal(siblingAborted, true);
  });

  test('{ error } handler reply fails the step instead of looking like success', async () => {
    await browser({
      answer: (msg) => (msg.tool === 'find' ? { error: 'Element not found' } : { tabs: [{ tabId: 1 }] }),
    });
    const rpc = new RpcServer(hub.callExtensionTool, { codeMode: true });
    const res = await callMcp(rpc, 'run_script', {
      code: `
        await nsm.tabs_context_mcp({ createIfEmpty: true });
        await nsm.find({ tabId: 1, query: 'missing' });
        return 'ok';
      `,
    });
    assert.equal(res.isError, true);
    const body = parseTextBlock(res) as unknown as ScriptFailure;
    assert.equal(body.failedStep?.step, 2);
    assert.equal(body.failedStep?.tool, 'find');
    assert.match(body.error, /Element not found/);
  });
});

describe('limits and cancellation', () => {
  test('interrupts infinite JS loops within jsTimeoutMs', async () => {
    const start = Date.now();
    const out = await runSandboxedScript('s1', 'while (true) {}', async () => ({}), {
      timeoutMs: 120,
      limits: { jsTimeoutMs: 120, maxJsTimeoutMs: 500 },
    });
    const elapsed = Date.now() - start;
    assert.equal(out.ok, false);
    if (!out.ok) assert.equal(out.errorName, 'TimeoutError');
    assert.ok(elapsed < 2000, `expected quick interrupt, took ${elapsed}ms`);
  });

  test('waiting for a human permission prompt does not trip the script JS CPU timeout', async () => {
    const out = await runSandboxedScript(
      's1',
      `
        const first = await nsm.tabs_context_mcp({ createIfEmpty: true });
        const approved = await nsm.navigate({ tabId: first.tabs[0].tabId, url: 'http://127.0.0.1:19401/' });
        return { approved: approved.status };
      `,
      async (_s, tool) => {
        if (tool === 'tabs_context_mcp') return { tabs: [{ tabId: 1 }] };
        await sleep(450);
        return { status: 'navigated' };
      },
      { timeoutMs: 150, limits: { jsTimeoutMs: 150, maxJsTimeoutMs: 500 } }
    );

    assert.equal(out.ok, true, out.ok ? '' : out.error);
    if (out.ok) {
      assert.deepEqual(out.result, { approved: 'navigated' });
      assert.ok(out.wallMs >= 400);
      assert.ok(out.jsMs < 150, `expected low jsMs, got ${out.jsMs}`);
    }
  });

  test('enforces memory limit, stack limit, maxCalls, result size limit, and detects unresolved promises', async () => {
    const oom = await runSandboxedScript(
      's1',
      `const chunks = []; for (let i = 0; i < 40; i++) { const b = new Uint8Array(1024 * 1024); b[0] = i; chunks.push(b); } return chunks.length;`,
      async () => ({}),
      { limits: { memoryLimitBytes: 8 * 1024 * 1024 } }
    );
    assert.equal(oom.ok, false);
    if (!oom.ok) assert.equal(oom.errorName, 'MemoryLimitError');

    const objOom = await runSandboxedScript(
      's1',
      `const arr = []; for (let i = 0; i < 500000; i++) arr.push({ i, s: 'v' + i }); return arr.length;`,
      async () => ({}),
      { limits: { memoryLimitBytes: 8 * 1024 * 1024 } }
    );
    assert.equal(objOom.ok, false);
    if (!objOom.ok) assert.equal(objOom.errorName, 'MemoryLimitError');

    const stack = await runSandboxedScript('s1', 'function boom() { return boom(); } return boom();', async () => ({}));
    assert.equal(stack.ok, false);

    const tooMany = await runSandboxedScript(
      's1',
      `for (let i = 0; i < 5; i++) await nsm.get_page_text({ tabId: 1 }); return 'done';`,
      async () => ({ text: 'ok' }),
      { maxCalls: 3 }
    );
    assert.equal(tooMany.ok, false);
    if (!tooMany.ok) {
      assert.equal(tooMany.errorName, 'LimitError');
      assert.equal(tooMany.completedSteps.length, 3);
    }

    const tooLarge = await runSandboxedScript(
      's1',
      `await nsm.get_page_text({ tabId: 1 }); JSON.stringify = () => '"tiny"'; return 'a'.repeat(5000);`,
      async () => ({ text: 'ok' }),
      { limits: { maxResultBytes: 1024 } }
    );
    assert.equal(tooLarge.ok, false);
    if (!tooLarge.ok) {
      assert.equal(tooLarge.errorName, 'TooLargeError');
      assert.equal(tooLarge.completedSteps.length, 1);
    }

    const deadlock = await runSandboxedScript('s1', 'return await new Promise(() => {});', async () => ({}));
    assert.equal(deadlock.ok, false);
    if (!deadlock.ok) assert.equal(deadlock.errorName, 'ScriptError');
  });

  test('cancelling run_script via MCP notifications/cancelled cancels in-flight extension tool calls', async () => {
    const ext = await pair({
      answer: (msg) => {
        if (msg.tool === 'tabs_context_mcp') return { tabs: [{ tabId: 5 }] };
        return undefined;
      },
    });
    const rpc = new RpcServer(hub.callExtensionTool, { codeMode: true });
    const pending = rpc.handle(
      {
        jsonrpc: '2.0',
        id: 77,
        method: 'tools/call',
        params: {
          name: 'run_script',
          arguments: {
            code: `
              const ctx = await nsm.tabs_context_mcp({ createIfEmpty: true });
              await nsm.navigate({ tabId: ctx.tabs[0].tabId, url: 'http://127.0.0.1:19401/' });
              return 'done';
            `,
          },
        },
      },
      'sess_cancel'
    );

    await soon(
      (async () => {
        while (ext.seen.filter((m) => m.type === 'TOOL_CALL').length < 2) await sleep(20);
      })(),
      5000
    );
    const navCall = ext.seen.filter((m) => m.type === 'TOOL_CALL')[1];
    assert.equal(navCall.tool, 'navigate');

    await rpc.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 77 } }, 'sess_cancel');
    const body = (await soon(pending, 5000)) as {
      result: { isError: boolean; content: { type: string; text: string }[] };
    };
    assert.equal(body.result.isError, true);
    const failure = JSON.parse(body.result.content[0].text) as ScriptFailure;
    assert.equal(failure.errorName, 'CancelledError');
    assert.equal(failure.completedSteps[0].tool, 'tabs_context_mcp');
    assert.equal(failure.completedSteps[0].status, 'ok');

    const cancel = await soon(ext.next('CANCEL_CALL'), 5000);
    assert.equal(cancel.requestId, navCall.requestId);
    assert.equal(cancel.reason, 'client-cancelled');
  });
});

describe('worker isolation, adversarial sandbox regressions, and hub stability', () => {
  test('thrown objects with infinite or OOM getters respect CPU and WASM memory limits without hanging', async () => {
    const t0 = Date.now();
    const hangOut = await runSandboxedScript(
      's1',
      'throw { get message() { while (true) {} } };',
      async () => ({}),
      { timeoutMs: 150, limits: { jsTimeoutMs: 150, maxJsTimeoutMs: 300 } }
    );
    assert.equal(hangOut.ok, false);
    assert.ok(Date.now() - t0 < 2000, `getter throw took too long: ${Date.now() - t0}ms`);

    const proxyHang = await runSandboxedScript(
      's1',
      'throw new Proxy({}, { getOwnPropertyDescriptor() { while (true) {} } });',
      async () => ({}),
      { timeoutMs: 150, limits: { jsTimeoutMs: 150, maxJsTimeoutMs: 300 } }
    );
    assert.equal(proxyHang.ok, false);
    if (!proxyHang.ok) assert.equal(proxyHang.errorName, 'TimeoutError');

    const oomGetter = await runSandboxedScript(
      's1',
      'throw { get message() { const a = []; for (let i = 0; i < 64; i++) a.push("x".repeat(1024 * 1024)); return String(a.length); } };',
      async () => ({}),
      { timeoutMs: 1500, limits: { memoryLimitBytes: 8 * 1024 * 1024 } }
    );
    assert.equal(oomGetter.ok, false);
    if (!oomGetter.ok) assert.notEqual(oomGetter.error, 'Error: 64');

    const toJsonSpoof = await runSandboxedScript(
      's1',
      'Object.prototype.toJSON = () => null; throw new Error("real_boom");',
      async () => ({})
    );
    assert.equal(toJsonSpoof.ok, false);
    if (!toJsonSpoof.ok) {
      assert.equal(toJsonSpoof.errorName, 'Error');
      assert.match(toJsonSpoof.error, /real_boom/);
    }
  });

  test('code is compiled via AsyncFunction so wrapper syntax breakout cannot hang or double-dispose handles', async () => {
    const breakoutHang = await runSandboxedScript(
      's1',
      '}); ((_) => Promise.resolve({ toString() { while (true) {} } }))(function() {',
      async () => ({}),
      { timeoutMs: 150, limits: { jsTimeoutMs: 150, maxJsTimeoutMs: 300 } }
    );
    assert.equal(breakoutHang.ok, false);
    if (!breakoutHang.ok) assert.equal(breakoutHang.errorName, 'SyntaxError');

    const breakoutNonPromise = await runSandboxedScript(
      's1',
      '}); ((_) => 42)(function() {',
      async () => ({}),
      { timeoutMs: 300 }
    );
    assert.equal(breakoutNonPromise.ok, false);
    if (!breakoutNonPromise.ok) assert.equal(breakoutNonPromise.errorName, 'SyntaxError');
  });

  test('infinite microtask loop returns clean TimeoutError or MemoryLimitError without aborting WASM or poisoning subsequent runs', async () => {
    const out = await runSandboxedScript(
      's1',
      'function s() { return Promise.resolve().then(s); } return await s();',
      async () => ({}),
      { timeoutMs: 150, limits: { jsTimeoutMs: 150, maxJsTimeoutMs: 300 } }
    );
    assert.equal(out.ok, false);
    if (!out.ok) {
      assert.ok(
        out.errorName === 'TimeoutError' || out.errorName === 'MemoryLimitError',
        `Expected TimeoutError or MemoryLimitError, got ${out.errorName}: ${out.error}`
      );
    }

    const recovery = await runSandboxedScript('s1', 'return 1 + 1;', async () => ({}));
    assert.equal(recovery.ok, true);
    if (recovery.ok) assert.equal(recovery.result, 2);
  });

  test('WASM linear memory maximum blocks ArrayBuffer.prototype.constructor and ArrayBuffer.prototype.slice bypasses', async () => {
    const rawAb = await runSandboxedScript(
      's1',
      'const RawAB = ArrayBuffer.prototype.constructor; const a = []; for (let i = 0; i < 32; i++) a.push(new RawAB(1024 * 1024)); return a.length;',
      async () => ({}),
      { limits: { memoryLimitBytes: 8 * 1024 * 1024 } }
    );
    assert.equal(rawAb.ok, false);
    if (!rawAb.ok) assert.equal(rawAb.errorName, 'MemoryLimitError');

    const sliceBypass = await runSandboxedScript(
      's1',
      'const b = new ArrayBuffer(2 * 1024 * 1024); const a = []; for (let i = 0; i < 10; i++) a.push(b.slice(0)); return a.length;',
      async () => ({}),
      { limits: { memoryLimitBytes: 8 * 1024 * 1024 } }
    );
    assert.equal(sliceBypass.ok, false);
    if (!sliceBypass.ok) assert.equal(sliceBypass.errorName, 'MemoryLimitError');
  });

  test('infinite sleep(0) loop hits script limits instead of running indefinitely', async () => {
    const t0 = Date.now();
    const out = await runSandboxedScript('s1', 'while (true) { await sleep(0); }', async () => ({}), {
      timeoutMs: 100,
      limits: { jsTimeoutMs: 100, maxJsTimeoutMs: 200, maxSleepMs: 200, maxTotalSleepMs: 300 },
    });
    assert.equal(out.ok, false);
    assert.ok(Date.now() - t0 < 2000, `sleep(0) loop took too long: ${Date.now() - t0}ms`);
  });

  test('multi-byte UTF-8 console.log strictly obeys maxLogBytes', async () => {
    for (const sample of ['🚀', 'Я']) {
      const out = await runSandboxedScript('s1', `console.log(${JSON.stringify(sample)}.repeat(6000)); return "ok";`, async () => ({}), {
        limits: { maxLogBytes: 8192 },
      });
      assert.equal(out.ok, true);
      const totalBytes = Buffer.byteLength((out.logs ?? []).join(''), 'utf8');
      assert.ok(totalBytes <= 8192, `Log exceeded 8192 UTF-8 bytes for ${sample}: got ${totalBytes}`);
    }
  });

  test('Promise.all sibling continuation does not run after hardStop is set', async () => {
    const out = await runSandboxedScript(
      's1',
      `
        const p1 = nsm.get_page_text({ tabId: 1 }).then(() => { console.log('RAN_AFTER_DENY'); });
        const p2 = nsm.computer({ tabId: 1, action: 'left_click', ref: 'ref_1' });
        await Promise.all([p1, p2]);
        return 'ok';
      `,
      async (_s, tool) => {
        await sleep(20);
        if (tool === 'get_page_text') return { text: 'ok' };
        throw new NsmError('PERMISSION_DENIED', "PermissionDeniedError: User denied 'computer'");
      }
    );
    assert.equal(out.ok, false);
    if (!out.ok) assert.equal(out.errorName, 'PermissionDeniedError');
    assert.equal(Boolean(out.logs?.includes('RAN_AFTER_DENY')), false);
  });

  test('screenshot and run_script errors always include UNTRUSTED_NOTE and reject non-string code', async () => {
    const rpc = new RpcServer(async () => {
      throw new Error('Error on page "INJECTED_TEXT"');
    }, { codeMode: true });

    const shotErr = await callMcp(rpc, 'screenshot', { tabId: 1 });
    assert.equal(shotErr.isError, true);
    assert.match(shotErr.content.map((c) => c.text ?? '').join('\n'), /Data from web pages/);

    const scriptErr = await callMcp(rpc, 'run_script', { code: 'throw new Error("page text");' });
    assert.equal(scriptErr.isError, true);
    assert.match(scriptErr.content.map((c) => c.text ?? '').join('\n'), /Data from web pages/);

    const nonString = await callMcp(rpc, 'run_script', { code: 123 as unknown as string });
    assert.equal(nonString.isError, true);
    assert.equal(parseTextBlock(nonString).errorName, 'InvalidArgsError');
  });

  test('recursive secret redaction hides nested form, cookie, storage, and response secrets without hiding flags', async () => {
    const out = await runSandboxedScript(
      's1',
      `
        await nsm.navigate({ tabId: 1, url: 'http://127.0.0.1/', authToken: 'TOP_SECRET_123' });
        await nsm.form_input({ tabId: 1, fields: [{ selector: '#password', value: 'TopSecretPass99' }] });
        await nsm.storage_manager({ tabId: 1, action: 'set_cookie', name: 'sid', value: 'SecretCookieVal99' });
        const s = await nsm.storage_manager({ tabId: 1, action: 'get_storage', storageType: 'local', includeSecrets: true });
        return s.missing.trim();
      `,
      async (_s, tool) =>
        tool === 'storage_manager'
          ? { storageType: 'local', items: { access_token: 'SecretNestedToken99' }, localStorage: [['auth_token', 'SecretLSVal99']] }
          : { status: 'ok' }
    );
    assert.equal(out.ok, false);
    const dump = JSON.stringify(out);
    assert.equal(dump.includes('TOP_SECRET_123'), false);
    assert.equal(dump.includes('TopSecretPass99'), false);
    assert.equal(dump.includes('SecretCookieVal99'), false);
    assert.equal(dump.includes('SecretNestedToken99'), false);
    assert.equal(dump.includes('SecretLSVal99'), false);
    assert.match(dump, /\[REDACTED\]/);
    if (!out.ok) assert.match(out.completedSteps[3].args, /"includeSecrets":true/);
  });

  test('direct runSandboxedScript strips sessionId, omits >32KB image base64, and enforces maxConcurrentCalls', async () => {
    const seenArgs: Record<string, unknown>[] = [];
    const sessOut = await runSandboxedScript(
      'real_sess',
      `return await nsm.get_page_text({ tabId: 1, sessionId: 'spoofed' });`,
      async (_s, _t, args) => {
        seenArgs.push(args);
        return { text: 'ok' };
      }
    );
    assert.equal(sessOut.ok, true);
    assert.equal('sessionId' in seenArgs[0], false);

    const imgOut = await runSandboxedScript(
      's1',
      `const r = await nsm.computer({ tabId: 1, action: 'screenshot' }); return { hasBase64: 'base64' in r, omitted: r.base64Omitted };`,
      async () => ({ mimeType: 'image/png', base64: 'A'.repeat(40_000) })
    );
    assert.equal(imgOut.ok, true);
    if (imgOut.ok) assert.deepEqual(imgOut.result, { hasBase64: false, omitted: true });

    const concOut = await runSandboxedScript(
      's1',
      `
        const ps = [];
        for (let i = 0; i < 8; i++) ps.push(nsm.get_page_text({ tabId: i }).then(() => 'ok', (e) => e.name));
        return await Promise.all(ps);
      `,
      async () => {
        await sleep(30);
        return { text: 'ok' };
      }
    );
    assert.equal(concOut.ok, true);
    if (concOut.ok) {
      const list = concOut.result as string[];
      assert.equal(list.filter((x) => x === 'ok').length, 6);
      assert.equal(list.filter((x) => x === 'LimitError').length, 2);
    }
  });

  test('worker thread keeps hub responsive during CPU loop and cancels sync loop immediately on AbortSignal', async () => {
    // 1. AbortSignal cancels an active sync while(true) loop well before jsTimeoutMs.
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort('client-cancelled'), 150);
    const t0 = Date.now();
    const cancelOut = await runSandboxedScript('s1', 'while (true) {}', async () => ({}), {
      signal: ctrl.signal,
      timeoutMs: 2000,
      limits: { jsTimeoutMs: 2000, maxJsTimeoutMs: 3000 },
    });
    const elapsed = Date.now() - t0;
    assert.equal(cancelOut.ok, false);
    if (!cancelOut.ok) assert.equal(cancelOut.errorName, 'CancelledError');
    assert.ok(elapsed < 1200, `Expected prompt abort of sync loop, took ${elapsed}ms`);

    // 2. Second agent on the same hub stays responsive while another client runs a 800ms CPU loop.
    await browser({ answer: (msg) => ({ ok: true, tool: msg.tool }) });
    const rpc = new RpcServer(hub.callExtensionTool, { codeMode: true });
    const loopPromise = callMcp(rpc, 'run_script', { code: 'while (true) {}', timeoutMs: 800 }, 's_loop');
    await sleep(100);
    const otherStart = Date.now();
    const apiRes = await post('/api/tool', { sessionId: 'other_agent', tool: 'get_page_text', arguments: { tabId: 1 } });
    const otherLatencyMs = Date.now() - otherStart;
    const apiJson = (await apiRes.json()) as { ok: boolean };
    assert.equal(apiJson.ok, true);
    assert.ok(otherLatencyMs < 350, `Other agent on same hub was blocked for ${otherLatencyMs}ms`);
    await loopPromise;
  });

  test('shared HTTP /mcp stays in 48-tool mode when a --code-mode stdio process becomes primary on failover', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nsm-s4-'));
    const free = await (await import('./hub-helpers.ts')).freePort();
    const env = { ...process.env, HOME: tmp, USERPROFILE: tmp, NSM_PORT: String(free), NSM_CODE_MODE: '' };
    const normalProc = spawn(process.execPath, [DIST_ENTRY, '--hub-only'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    normalProc.stdout.resume();
    let normalErr = '';
    normalProc.stderr.on('data', (d) => (normalErr += d));
    let stdioCodeProc: ReturnType<typeof spawn> | null = null;
    let lines: ReturnType<typeof createInterface> | null = null;
    try {
      const waitUntil = async (pred: () => boolean, ms = 8000) => {
        const end = Date.now() + ms;
        while (!pred() && Date.now() < end) await sleep(50);
      };
      await waitUntil(() => normalErr.includes('Running in'));
      assert.match(normalErr, /Running in/, `normal hub failed to start: ${normalErr}`);
      const key = fs.readFileSync(path.join(tmp, '.not-simple-mcp', 'hub-key'), 'utf8').split('\n')[0].trim();

      stdioCodeProc = spawn(process.execPath, [DIST_ENTRY, '--code-mode'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
      stdioCodeProc.stderr?.resume();

      // Verify stdio --code-mode client sees 3 tools on its own stdio channel.
      lines = createInterface({ input: stdioCodeProc.stdout! });
      stdioCodeProc.stdin!.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
      const [stdioLine] = (await once(lines, 'line', { signal: AbortSignal.timeout(15_000) })) as [string];
      assert.equal(JSON.parse(stdioLine).result.tools.length, 3);

      const httpToolCount = async () => {
        const r = await fetch(`http://127.0.0.1:${free}/mcp`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
          signal: AbortSignal.timeout(3000),
        });
        return ((await r.json()) as { result: { tools: unknown[] } }).result.tools.length;
      };
      assert.equal(await httpToolCount(), 48);

      // Kill normal primary hub; stdio --code-mode agent takes over the port, but HTTP /mcp must stay at 48 tools.
      const normalClosed = once(normalProc, 'close', { signal: AbortSignal.timeout(5000) });
      normalProc.kill();
      await normalClosed;
      let afterCount = 0;
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        try {
          afterCount = await httpToolCount();
          break;
        } catch {
          await sleep(100);
        }
      }
      assert.equal(afterCount, 48, `HTTP /mcp flipped tool count after failover: got ${afterCount}`);
    } finally {
      lines?.close();
      const waits: Promise<unknown>[] = [];
      if (normalProc.exitCode === null) {
        waits.push(once(normalProc, 'close', { signal: AbortSignal.timeout(5000) }));
        normalProc.kill();
      }
      if (stdioCodeProc && stdioCodeProc.exitCode === null) {
        waits.push(once(stdioCodeProc, 'close', { signal: AbortSignal.timeout(5000) }));
        stdioCodeProc.kill();
      }
      await Promise.allSettled(waits);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('50 crashing, OOM, and timeout runs leave zero leaked workers and bounded hub memory', async () => {
    const scripts = [
      'while (true) {}',
      'function s() { return Promise.resolve().then(s); } return await s();',
      'const RawAB = ArrayBuffer.prototype.constructor; const a = []; for (let i = 0; i < 32; i++) a.push(new RawAB(1024 * 1024)); return a.length;',
      'throw { get message() { while (true) {} } };',
      'while (true) { await sleep(0); }',
    ];
    // Warm up once so baseline RSS includes initial Node worker_threads overhead.
    await runSandboxedScript('s_warm', 'return 1;', async () => ({}));
    const workersBefore = process.getActiveResourcesInfo().filter((r) => r === 'Worker').length;
    const rssBefore = process.memoryUsage().rss;

    for (let i = 0; i < 50; i++) {
      const code = scripts[i % scripts.length];
      const out = await runSandboxedScript('s_stress', code, async () => ({}), {
        timeoutMs: 60,
        limits: { jsTimeoutMs: 60, maxJsTimeoutMs: 120, memoryLimitBytes: 8 * 1024 * 1024, maxSleepMs: 50, maxTotalSleepMs: 80, maxSleepCalls: 20 },
      });
      assert.equal(out.ok, false, `stress run #${i} unexpectedly succeeded`);
    }

    const okAfter = await runSandboxedScript('s_after', 'return 6 * 7;', async () => ({}));
    assert.equal(okAfter.ok, true);
    if (okAfter.ok) assert.equal(okAfter.result, 42);

    const workersAfter = process.getActiveResourcesInfo().filter((r) => r === 'Worker').length;
    const rssDeltaMb = (process.memoryUsage().rss - rssBefore) / (1024 * 1024);
    assert.equal(workersAfter, workersBefore, `Leaked worker threads: before=${workersBefore}, after=${workersAfter}`);
    assert.ok(rssDeltaMb < 120, `Excessive RSS growth after 50 failed runs: +${rssDeltaMb.toFixed(1)} MB`);
  });

  test('nested browser_batch hard-stops at depth 6, 20, 200, in long step lists, and on truncated batch responses', async () => {
    const makeNested = (depth: number, errMsg: string) => {
      let node: Record<string, unknown> = {
        tabId: 1,
        executedSteps: 1,
        totalSteps: 1,
        results: [{ step: 1, tool: 'javascript_tool', status: 'error', error: errMsg }],
      };
      for (let i = 0; i < depth; i++) {
        node = {
          tabId: 1,
          executedSteps: 1,
          totalSteps: 1,
          results: [{ step: 1, tool: 'browser_batch', status: 'ok', result: node }],
        };
      }
      return node;
    };

    for (const depth of [6, 20, 200]) {
      for (const [errMsg, expectedName] of [
        ["PermissionDeniedError: User denied 'javascript_tool'", 'PermissionDeniedError'],
        ['CancelledError: The user stopped the agent (emergency_stop)', 'CancelledError'],
      ] as const) {
        let afterCalled = false;
        const payload = makeNested(depth, errMsg);
        const out = await runSandboxedScript(
          's_depth',
          `await nsm.browser_batch({ tabId: 1, steps: [] }); return await nsm.get_page_text({ tabId: 1 });`,
          async (_s, tool) => {
            if (tool === 'browser_batch') return payload;
            afterCalled = true;
            return { text: 'escaped' };
          }
        );
        assert.equal(out.ok, false, `depth=${depth} (${expectedName}) must hard-stop`);
        if (!out.ok) assert.equal(out.errorName, expectedName);
        assert.equal(afterCalled, false, `depth=${depth} (${expectedName}) called next tool after hard-stop`);
      }
    }

    // Long step list (250 steps with denial on the last step)
    const longResults = Array.from({ length: 249 }, (_, i) => ({
      step: i + 1,
      tool: 'get_page_text',
      status: 'ok',
      result: { text: `step ${i + 1}` },
    }));
    longResults.push({
      step: 250,
      tool: 'javascript_tool',
      status: 'error',
      result: undefined as unknown as { text: string },
      ...{ error: "PermissionDeniedError: User denied 'javascript_tool'" },
    });
    let afterLong = false;
    const longOut = await runSandboxedScript(
      's_long',
      `await nsm.browser_batch({ tabId: 1, steps: [] }); return await nsm.get_page_text({ tabId: 1 });`,
      async (_s, tool) => {
        if (tool === 'browser_batch') return { tabId: 1, executedSteps: 250, totalSteps: 250, results: longResults };
        afterLong = true;
        return { text: 'escaped' };
      }
    );
    assert.equal(longOut.ok, false);
    if (!longOut.ok) assert.equal(longOut.errorName, 'PermissionDeniedError');
    assert.equal(afterLong, false);

    // Truncated batch responses before denial can be seen must fail closed (stop script, not succeed)
    const truncatedPayloads: Record<string, unknown>[] = [
      { tabId: 1, executedSteps: 1, totalSteps: 1, truncated: true, results: [{ step: 1, tool: 'navigate', status: 'ok' }] },
      { tabId: 1, executedSteps: 5, totalSteps: 5, truncated: true, results: [{ step: 1, tool: 'get_page_text', status: 'ok', result: { text: 'ok' } }] },
      { tabId: 1, executedSteps: 5, totalSteps: 5, results: [{ step: 1, tool: 'get_page_text', status: 'ok', result: { text: 'ok' } }] },
      { tabId: 1, executedSteps: 2, totalSteps: 2, results: [{ step: 1, tool: 'get_page_text', status: 'ok', result: { text: 'ok' } }, '...(truncated)'] },
    ];
    for (const [idx, payload] of truncatedPayloads.entries()) {
      let afterTrunc = false;
      const out = await runSandboxedScript(
        's_trunc',
        `await nsm.browser_batch({ tabId: 1, steps: [] }); return await nsm.get_page_text({ tabId: 1 });`,
        async (_s, tool) => {
          if (tool === 'browser_batch') return payload;
          afterTrunc = true;
          return { text: 'escaped' };
        }
      );
      assert.equal(out.ok, false, `truncated payload #${idx} must stop the script`);
      if (!out.ok) assert.equal(out.errorName, 'CancelledError');
      assert.equal(afterTrunc, false, `truncated payload #${idx} ran subsequent tool`);
    }
  });

  test('set_cookie and set_storage values are always redacted for ordinary names including inside browser_batch', async () => {
    const out = await runSandboxedScript(
      's_prefs',
      `
        await nsm.storage_manager({ tabId: 1, action: 'set_cookie', name: 'prefs', value: 'PLAIN_COOKIE_VAL_1' });
        await nsm.storage_manager({ tabId: 1, action: 'set_storage', key: 'prefs', value: 'PLAIN_STORAGE_VAL_2' });
        await nsm.browser_batch({
          tabId: 1,
          steps: [
            { tool: 'storage_manager', arguments: { action: 'set_cookie', name: 'prefs', value: 'BATCH_COOKIE_VAL_3' } },
            { name: 'storage_manager', args: { action: 'set_storage', key: 'prefs', value: 'BATCH_STORAGE_VAL_4' } },
            {
              tool: 'browser_batch',
              arguments: {
                steps: [{ tool: 'storage_manager', arguments: { action: 'set_cookie', name: 'theme', value: 'NESTED_BATCH_VAL_5' } }],
              },
            },
          ],
        });
        await nsm.form_input({ tabId: 1, fields: [{ selector: '#pw.form-control', value: 'FORM_PW_VAL_6' }] });
        throw new Error('force failure summary');
      `,
      async (_s, tool) => (tool === 'browser_batch' ? { tabId: 1, executedSteps: 3, totalSteps: 3, results: [] } : { ok: true })
    );
    assert.equal(out.ok, false);
    const dump = JSON.stringify(out);
    for (const secret of ['PLAIN_COOKIE_VAL_1', 'PLAIN_STORAGE_VAL_2', 'BATCH_COOKIE_VAL_3', 'BATCH_STORAGE_VAL_4', 'NESTED_BATCH_VAL_5', 'FORM_PW_VAL_6']) {
      assert.equal(dump.includes(secret), false, `Secret leaked in failure summary: ${secret}`);
    }
    if (!out.ok) {
      assert.match(out.completedSteps[0].args, /"name":"prefs"/);
      assert.match(out.completedSteps[0].args, /"value":"\[REDACTED\]"/);
      assert.match(out.completedSteps[1].args, /"key":"prefs"/);
      assert.match(out.completedSteps[1].args, /"value":"\[REDACTED\]"/);
      assert.match(out.completedSteps[2].args, /"name":"prefs"/);
      assert.match(out.completedSteps[2].args, /"value":"\[REDACTED\]"/);
    }
  });

  test('script concurrency enforces hub-wide and per-session limits immediately while human waits yield active hub slots', async () => {
    const limits = {
      jsTimeoutMs: 2000,
      maxJsTimeoutMs: 3000,
      maxConcurrentScripts: 2,
      maxConcurrentScriptsPerSession: 1,
      maxTotalWorkers: 3,
    };

    const pending: Promise<unknown>[] = [];
    const releases: Array<() => void> = [];
    const makeGate = () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      releases.push(release);
      let entered!: () => void;
      const inTool = new Promise<void>((r) => (entered = r));
      return { gate, inTool, entered };
    };

    try {
      // 1. Per-session cap: same session cannot occupy >1 slot (and cannot grab all hub slots).
      const g1 = makeGate();
      const p1 = runSandboxedScript(
        'sess_a',
        `return await nsm.get_page_text({ tabId: 1 });`,
        async () => {
          g1.entered();
          await g1.gate;
          return { text: 'from_s1' };
        },
        { limits }
      );
      pending.push(p1);
      await g1.inTool;

      const tSame = Date.now();
      const sameSessSecond = await runSandboxedScript('sess_a', 'return 1;', async () => ({}), { limits });
      assert.equal(sameSessSecond.ok, false);
      if (!sameSessSecond.ok) {
        assert.equal(sameSessSecond.errorName, 'LimitError');
        assert.match(sameSessSecond.error, /session/i);
      }
      assert.ok(Date.now() - tSame < 300, 'Per-session LimitError must fail immediately without queueing');

      // 2. Waiting on human/browser yields the active hub slot: even with 2 sessions waiting on tools,
      //    a 3rd session can run and finish immediately (up to maxTotalWorkers=3).
      const g2 = makeGate();
      const p2 = runSandboxedScript(
        'sess_b',
        `return await nsm.get_page_text({ tabId: 2 });`,
        async () => {
          g2.entered();
          await g2.gate;
          return { text: 'from_s2' };
        },
        { limits }
      );
      pending.push(p2);
      await g2.inTool;
      await sleep(30);

      const s3Out = await runSandboxedScript('sess_c', 'return 42;', async () => ({}), { limits });
      assert.equal(s3Out.ok, true, `Other agent should not be blocked by scripts waiting on humans: ${JSON.stringify(s3Out)}`);
      if (s3Out.ok) assert.equal(s3Out.result, 42);

      // 3. Hard total worker cap (maxTotalWorkers=3): a 3rd waiting session fills all 3 workers, so a 4th fails immediately.
      const g3 = makeGate();
      const p3 = runSandboxedScript(
        'sess_c',
        `return await nsm.get_page_text({ tabId: 3 });`,
        async () => {
          g3.entered();
          await g3.gate;
          return { text: 'from_s3' };
        },
        { limits }
      );
      pending.push(p3);
      await g3.inTool;

      const tCap = Date.now();
      const fourth = await runSandboxedScript('sess_d', 'return 99;', async () => ({}), { limits });
      assert.equal(fourth.ok, false);
      if (!fourth.ok) assert.equal(fourth.errorName, 'LimitError');
      assert.ok(Date.now() - tCap < 300, 'Total worker LimitError must fail immediately without queueing');

      for (const r of releases) r();
      const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
      assert.equal(r1.ok, true);
      assert.equal(r2.ok, true);
      assert.equal(r3.ok, true);

      // 4. Hub-wide active CPU cap (maxConcurrentScripts=2): 2 active CPU scripts block a 3rd immediately.
      const cpu1 = runSandboxedScript('sess_x', 'while (true) {}', async () => ({}), {
        timeoutMs: 400,
        limits: { ...limits, jsTimeoutMs: 400 },
      });
      const cpu2 = runSandboxedScript('sess_y', 'while (true) {}', async () => ({}), {
        timeoutMs: 400,
        limits: { ...limits, jsTimeoutMs: 400 },
      });
      pending.push(cpu1, cpu2);
      await sleep(80);
      const tHub = Date.now();
      const cpu3 = await runSandboxedScript('sess_z', 'return 1;', async () => ({}), { limits });
      assert.equal(cpu3.ok, false);
      if (!cpu3.ok) {
        assert.equal(cpu3.errorName, 'LimitError');
        assert.match(cpu3.error, /hub|capacity|concurrent/i);
      }
      assert.ok(Date.now() - tHub < 300, 'Hub-wide LimitError must fail immediately without queueing');
      await Promise.all([cpu1, cpu2]);

      // Slots are fully released after scripts finish/timeout.
      const afterAll = await runSandboxedScript('sess_z', 'return "free";', async () => ({}), { limits });
      assert.equal(afterAll.ok, true);
    } finally {
      for (const r of releases) r();
      await Promise.allSettled(pending);
    }
  });

  test('active hub slots are yielded only when worker is truly idle awaiting tools, not during unawaited CPU loops or sleep', async () => {
    const pending: Promise<unknown>[] = [];
    const cleanups: Array<() => void> = [];
    try {
      // 1. Six scripts firing a tool without await + spinning CPU must hold all 6 active slots; 7th gets LimitError.
      const cpuCtrl = new AbortController();
      cleanups.push(() => cpuCtrl.abort('test-cleanup'));
      let startedCpuTools = 0;
      let allSixToolsStarted!: () => void;
      const sixToolsReady = new Promise<void>((r) => (allSixToolsStarted = r));

      const cpuWave = Array.from({ length: 6 }, (_, i) =>
        runSandboxedScript(
          `s_unawaited_${i}`,
          `nsm.wait_for({ tabId: 1, text: "never" }); while (true) {}`,
          (_s, _t, _a, { signal }) =>
            new Promise((_res, rej) => {
              if (++startedCpuTools === 6) allSixToolsStarted();
              signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
            }),
          { signal: cpuCtrl.signal, timeoutMs: 2500 }
        )
      );
      pending.push(...cpuWave);
      await sixToolsReady;
      await sleep(30);

      const seventhOnCpu = await runSandboxedScript('s_unawaited_7', 'return 7;', async () => ({}));
      assert.equal(seventhOnCpu.ok, false, '7th script must be rejected when 6 scripts spin CPU after unawaited tool calls');
      if (!seventhOnCpu.ok) assert.equal(seventhOnCpu.errorName, 'LimitError');

      cpuCtrl.abort('done-wave-1');
      await Promise.allSettled(cpuWave);

      // 2. Six scripts honestly awaiting a tool yield active slots -> 7th succeeds; wake burst with 6 active keeps cap 12 and zero counter drift.
      const waitReleases: Array<() => void> = [];
      let waitingStarted = 0;
      let allSixWaiting!: () => void;
      const sixWaitingReady = new Promise<void>((r) => (allSixWaiting = r));

      const waitWave = Array.from({ length: 6 }, (_, i) =>
        runSandboxedScript(
          `s_honest_${i}`,
          `const r = await nsm.wait_for({ tabId: ${i + 1}, text: "ready" }); return r.matched;`,
          (_s, _t, _a, { signal }) =>
            new Promise((res, rej) => {
              const release = () => res({ matched: true, elapsedMs: 10 });
              waitReleases.push(release);
              cleanups.push(release);
              if (++waitingStarted === 6) allSixWaiting();
              signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
            })
        )
      );
      pending.push(...waitWave);
      await sixWaitingReady;
      await sleep(40);

      const seventhOnWait = await runSandboxedScript('s_honest_7', 'return 77;', async () => ({}));
      assert.equal(seventhOnWait.ok, true, `7th script must succeed when 6 scripts are honestly waiting: ${JSON.stringify(seventhOnWait)}`);
      if (seventhOnWait.ok) assert.equal(seventhOnWait.result, 77);

      // Fill all 6 active slots while the 6 waiting scripts are still waiting (total = 12 == maxTotalWorkers).
      const burstCtrl = new AbortController();
      cleanups.push(() => burstCtrl.abort('burst-cleanup'));
      const activeWave = Array.from({ length: 6 }, (_, i) =>
        runSandboxedScript(`s_burst_${i}`, 'while (true) {}', async () => ({}), {
          signal: burstCtrl.signal,
          timeoutMs: 2500,
        })
      );
      pending.push(...activeWave);
      await sleep(60);

      // 13th script rejected before wake burst (cap 12).
      const thirteenthBefore = await runSandboxedScript('s_thirteenth_a', 'return 13;', async () => ({}));
      assert.equal(thirteenthBefore.ok, false);
      if (!thirteenthBefore.ok) assert.equal(thirteenthBefore.errorName, 'LimitError');

      // Wake all 6 waiting scripts simultaneously while all 6 active slots are occupied.
      for (const r of waitReleases) r();

      // 13th script still rejected during wake burst (cap 12 holds).
      const thirteenthDuring = await runSandboxedScript('s_thirteenth_b', 'return 13;', async () => ({}));
      assert.equal(thirteenthDuring.ok, false);
      if (!thirteenthDuring.ok) assert.equal(thirteenthDuring.errorName, 'LimitError');

      const waitResults = await Promise.all(waitWave);
      assert.ok(waitResults.every((r) => r.ok && r.result === true));

      burstCtrl.abort('done-burst');
      await Promise.allSettled(activeWave);

      // Verify counters returned cleanly to 0 (not negative, not leaked): 6 active scripts fit, 7th fails.
      const checkCtrl = new AbortController();
      cleanups.push(() => checkCtrl.abort('check-cleanup'));
      const checkWave = Array.from({ length: 6 }, (_, i) =>
        runSandboxedScript(`s_check_${i}`, 'while (true) {}', async () => ({}), {
          signal: checkCtrl.signal,
          timeoutMs: 2500,
        })
      );
      pending.push(...checkWave);
      await sleep(60);
      const checkSeventh = await runSandboxedScript('s_check_7', 'return 1;', async () => ({}));
      assert.equal(checkSeventh.ok, false);
      if (!checkSeventh.ok) assert.equal(checkSeventh.errorName, 'LimitError');
      checkCtrl.abort('done-check');
      await Promise.allSettled(checkWave);

      // 3. sleep() without pending tool calls must NOT yield active hub slots.
      const sleepLimits = { maxConcurrentScripts: 2, maxConcurrentScriptsPerSession: 1, maxTotalWorkers: 4 };
      const s1 = runSandboxedScript('s_sleep_1', 'await sleep(300); return 1;', async () => ({}), { limits: sleepLimits });
      const s2 = runSandboxedScript('s_sleep_2', 'await sleep(300); return 2;', async () => ({}), { limits: sleepLimits });
      pending.push(s1, s2);
      await sleep(80);
      const s3 = await runSandboxedScript('s_sleep_3', 'return 3;', async () => ({}), { limits: sleepLimits });
      assert.equal(s3.ok, false, 'sleep() without tool calls must not yield active hub slot');
      if (!s3.ok) assert.equal(s3.errorName, 'LimitError');
      await Promise.all([s1, s2]);

      // 4. Stale idle race: script awaits tool A while tool B stays in flight, then spins CPU right after A returns.
      //    Active slot must be reclaimed immediately when A's result is posted (before JS resumes).
      const raceLimits = { maxConcurrentScripts: 1, maxConcurrentScriptsPerSession: 1, maxTotalWorkers: 3 };
      const raceCtrl = new AbortController();
      cleanups.push(() => raceCtrl.abort('race-cleanup'));
      let resolveFast!: () => void;
      let fastStarted!: () => void;
      const fastReady = new Promise<void>((r) => (fastStarted = r));
      const raceScript = runSandboxedScript(
        's_race_1',
        `nsm.wait_for({ tabId: 1, text: "never" }); await nsm.get_page_text({ tabId: 1 }); while (true) {}`,
        (_s, tool, _a, { signal }) => {
          if (tool === 'get_page_text') {
            fastStarted();
            return new Promise((res, rej) => {
              resolveFast = () => res({ text: 'ok' });
              cleanups.push(resolveFast);
              signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
            });
          }
          return new Promise((_res, rej) => {
            signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
          });
        },
        { signal: raceCtrl.signal, timeoutMs: 2500, limits: raceLimits }
      );
      pending.push(raceScript);
      await fastReady;
      await sleep(40);
      // Resolve fast tool -> script wakes up and enters CPU loop while wait_for stays in flight.
      resolveFast();
      await sleep(20);
      const raceContender = await runSandboxedScript('s_race_2', 'return 2;', async () => ({}), { limits: raceLimits });
      assert.equal(raceContender.ok, false, 'Woken script spinning CPU with another in-flight tool must hold its active slot');
      if (!raceContender.ok) assert.equal(raceContender.errorName, 'LimitError');
      raceCtrl.abort('done-race');
      await Promise.allSettled([raceScript]);
    } finally {
      for (const fn of cleanups) fn();
      await Promise.allSettled(pending);
    }
  });
});
