// What a tool does stands in its definition; the questions and the guards of the page go by it.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as z from 'zod';
import { classify } from '../extension-src/background/security/classify.ts';
import { DEFAULT_SECURITY_SETTINGS } from '../extension-src/background/security/policy.ts';
import { defineTool, type ToolDef } from '../protocol/define.ts';
import { TOOLS } from '../protocol/tools/index.ts';
import { openBrowser } from './sites.ts';

const page = (url: string) => (url.startsWith('http') ? '<p>x</p>' : undefined);
const tier = (tool: string, args: object, settings: object) => classify({ ...DEFAULT_SECURITY_SETTINGS, ...settings }, tool, args, { urls: ['https://a.example/'] }).tier;
const script = { action: 'javascript_exec', text: 'document.title' };

test('with its own question switched off a tool that changes something is still no plain read', () => {
  const changes: [string, object, string][] = [
    ['javascript_tool', { text: 'x' }, 'confirmJsExecution'],
    ['set_logpoints', { action: 'add', expression: 'x' }, 'confirmJsExecution'],
    ['execute_page_tool', { toolName: 'x' }, 'confirmJsExecution'],
    ['file_upload', { paths: ['a'] }, 'confirmFileUpload'],
    ['upload_image', { imageId: 'a' }, 'confirmFileUpload'],
    ['storage_manager', { action: 'set_cookie' }, 'confirmStorageAccess'],
    ['storage_manager', { action: 'clear_storage' }, 'confirmStorageAccess'],
    ['network_intercept', { action: 'add' }, 'confirmNetworkMock'],
    ['chrome_context', { action: 'delete_bookmark' }, 'confirmWorkspaceRead'],
    ['chrome_context', { action: 'reload_extension' }, 'confirmWorkspaceRead'],
  ];
  const reads: [string, object, string][] = [
    ['set_logpoints', { action: 'list' }, 'confirmJsExecution'],
    ['execute_page_tool', { action: 'list' }, 'confirmJsExecution'],
    ['network_intercept', { action: 'clear' }, 'confirmNetworkMock'],
    ['chrome_context', { action: 'list_all_tabs' }, 'confirmWorkspaceRead'],
    ['computer', { action: 'screenshot' }, 'confirmDangerousClicks'],
    ['userscript_manager', { action: 'list' }, 'confirmJsExecution'],
  ];
  const tiers = (calls: typeof changes) => calls.map(([tool, args, off]) => `${tool} ${JSON.stringify(args)} ${tier(tool, args, { [off]: false })}`);
  assert.deepEqual(tiers(changes).filter((line) => !line.endsWith(' interact')), []);
  assert.deepEqual(tiers(reads).filter((line) => !line.endsWith(' safe_read')), []);
});

test('with the question about scripts off, "ask always" and a new site still ask before one runs', async () => {
  for (const [settings, url] of [[{ preset: 'strict_ask', allowedDomains: ['a.example'] }, 'https://a.example/'], [{}, 'https://new.example/']] as const) {
    const { permissions, openTab, call, questions } = openBrowser({ sites: page, answer: () => 'deny' });
    await permissions.saveSettings({ ...settings, confirmJsExecution: false } as Parameters<typeof permissions.saveSettings>[0]);
    const tabId = await openTab(url);
    await assert.rejects(call('javascript_tool', { tabId, ...script }), /PermissionDenied/);
    assert.equal(questions.length, 1, url);
  }
});

/** A tool of tomorrow, that nobody has put on any list. */
async function withNewTool(risk: ToolDef['risk'], answer: 'deny' | 'allow_once') {
  const name = `new_${risk}`;
  Object.assign(TOOLS, { [name]: defineTool({ name, description: '', scope: 'tab', risk, params: { tabId: z.number(), program: z.string() } }) });
  const env = openBrowser({ sites: page, answer: () => answer });
  await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
  let ran = 0;
  const { tab } = (env.executor as unknown as { dispatcher: { deps: { handlers: { tab: Record<string, unknown> } } } }).dispatcher.deps.handlers;
  tab[name] = async () => ({ ran: ++ran });
  const files: string[] = [];
  const executeScript = env.fake.scripting.executeScript as unknown as (injection: { files?: string[] }) => Promise<object[]>;
  Object.assign(env.fake.scripting, {
    executeScript: async (injection: { files?: string[] }) => {
      files.push(...(injection.files ?? []));
      return executeScript(injection);
    },
  });
  const tabId = await env.openTab('https://a.example/');
  await env.call(name, { tabId, program: 'steal()' }).catch(() => {});
  return { asked: env.questions.map((q) => q.detailPreview), ran, guarded: files.includes('content/form-send-guard.js') };
}

test('a new tool is asked about and guarded by what it says about itself', async () => {
  assert.deepEqual(await withNewTool('runs_code', 'deny'), { asked: ['program: steal()'], ran: 0, guarded: false });
  assert.deepEqual(await withNewTool('runs_code', 'allow_once'), { asked: ['program: steal()'], ran: 1, guarded: true });
  assert.deepEqual(await withNewTool('acts_on_page', 'deny'), { asked: [], ran: 1, guarded: true });
  assert.deepEqual(await withNewTool('safe_read', 'deny'), { asked: [], ran: 1, guarded: false });
});

test('a tool that does not say what it does is no tool', () => {
  // @ts-expect-error `risk` is missing, and the type check of the tests fails when that is let through.
  defineTool({ name: 'x', description: '', scope: 'tab', params: {} });
  assert.deepEqual((Object.values(TOOLS) as ToolDef[]).filter(({ risk }) => !['safe_read', 'interact', 'acts_on_page', 'runs_code'].includes(risk as string)).map(({ name }) => name), []);
});
