import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { assertAllowed, type SessionCall } from '../dispatch.ts';
import { formatUserScript, type SyntaxCheck, type Userscript } from '../userscript-manager.ts';
import type { ToolContext } from './context.ts';

export class UserscriptTools {
  constructor(private readonly ctx: ToolContext) {}

  /** The script the call is about, as it will be after `create` and `update`. */
  private scriptMeant(args: Partial<ToolArgs<'userscript_manager'>>): Userscript | undefined {
    const { userscripts } = this.ctx;
    if (args.action === 'create' || args.action === 'update') return userscripts.draft(args);
    if (args.action !== 'toggle' && args.action !== 'delete' && args.action !== 'run_now') return undefined;
    const script = userscripts.findScript(args.scriptId || args.name);
    if (!script) throw new Error(`Userscript '${args.scriptId || args.name || ''}' not found`);
    return script;
  }

  async runUserscriptManager(rawArgs: ToolArgs<'userscript_manager'>, { sessionId, startTs, call }: SessionCall) {
    await this.ctx.userscripts.init();
    const script = this.scriptMeant(rawArgs);
    // Without `enabled` it is the other way round from now, not from whenever the person answers.
    const args = rawArgs.action === 'toggle' ? { ...rawArgs, enabled: rawArgs.enabled ?? !script?.enabled } : rawArgs;
    let targetTabUrl: string | null = null;
    if (typeof args.tabId === 'number') {
      const asserted = await this.ctx.tabGroups.assertTabConfinement(sessionId, args.tabId);
      targetTabUrl = asserted.tab?.url || null;
    }
    const perm = await this.ctx.permissions.checkToolPermission(
      sessionId,
      args.tabId || null,
      'userscript_manager',
      targetTabUrl,
      args,
      { call, script }
    );
    assertAllowed(perm);
    const res = await this.handleUserscriptManager(args, targetTabUrl, script, (code) => this.syntaxError(sessionId, args.tabId, code));
    this.ctx.permissions.recordAudit({
      sessionId,
      tabId: args.tabId || null,
      tool: 'userscript_manager',
      riskTier: perm.tier || 'safe_read',
      decision: perm.decision || 'auto',
      status: 'ok',
      durationMs: Date.now() - startTs,
      summary: `userscript_manager.${args.action || 'list'}`,
    });
    return res;
  }

  /** `undefined` when there is no tab to read the code in. */
  private async syntaxError(sessionId: string, tabId: number | undefined, code: string) {
    const readIn = tabId ?? (await this.ctx.tabGroups.getOrCreateSessionTabContext(sessionId, { createIfEmpty: false })).tabs[0]?.tabId;
    return readIn ? this.ctx.cdp.syntaxError(readIn, code).catch(() => undefined) : undefined;
  }

  async handleUserscriptManager(
    args: Partial<ToolArgs<'userscript_manager'>>,
    currentTabUrl: string | null,
    script = this.scriptMeant(args),
    syntaxError?: SyntaxCheck
  ) {
    await this.ctx.userscripts.init();
    const action = args.action || 'list';

    if (action === 'check_api') {
      const available = await this.ctx.userscripts.isUserScriptsApiAvailable();
      return {
        userScriptsApiAvailable: available,
        extensionId: typeof chrome !== 'undefined' && chrome.runtime?.id ? chrome.runtime.id : '',
        instructions: available
          ? 'chrome.userScripts MV3 API is enabled and ready for persistent JS userscripts.'
          : 'To run persistent JS userscripts automatically on page load, open chrome://extensions, click Details on Not Simple MCP, and enable "Allow User Scripts" (or enable Developer Mode). Custom CSS and Declarative DOM rules work immediately even without it.',
      };
    }

    if (action === 'list') {
      return this.ctx.userscripts.list({ url: args.url || currentTabUrl || '' });
    }

    if (action === 'get') {
      return this.ctx.userscripts.get(args.scriptId || args.name);
    }

    if (action === 'create' || action === 'update') {
      return this.ctx.userscripts.save(script as Userscript, args.applyToOpenTabs, syntaxError);
    }

    if (action === 'toggle') {
      return this.ctx.userscripts.toggle(args.scriptId || args.name, args.enabled);
    }

    if (action === 'delete') {
      return this.ctx.userscripts.remove(args.scriptId || args.name);
    }

    if (action === 'export_userjs') {
      const found = await this.ctx.userscripts.get(args.scriptId || args.name);
      const source = formatUserScript(found.script);
      return {
        scriptId: found.script.id,
        name: found.script.name,
        filename: `${found.script.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'script'}.user.js`,
        textContent: source,
        userjsSource: source,
      };
    }

    if (action === 'run_now') {
      if (typeof args.tabId !== 'number') {
        throw new Error('tabId is required for userscript_manager action="run_now"');
      }
      return this.ctx.userscripts.runNow(args.tabId, args.scriptId || args.name, this.ctx.cdp);
    }

    throw new Error(`Unknown userscript_manager action: ${action}`);
  }
}
