import { NsmError } from '../../../protocol/errors.ts';
import { noteAgentCode } from '../page-marks.ts';
import { isOnSite } from './on-site.ts';
import type { CdpSession } from './session.ts';
import { syntaxError } from './syntax.ts';

/** Scripts that run before the page's own. */
export class InitScripts {
  private readonly session: CdpSession;
  private readonly initScripts = new Map<number, { identifier: string; sourcePreview: string }[]>();

  constructor(session: CdpSession) {
    this.session = session;
    session.held.register('init scripts', this.initScripts);
  }

  /** Chrome runs it in every page the tab opens from now on, so it asks itself where it is. */
  async addInitScript(tabId: number, source: string, site: string) {
    const clean = String(source || '').trim();
    if (!clean) throw new Error('initScript source cannot be empty');
    await this.session.ensureAttached(tabId);
    // Only a script that is whole stays inside the braces.
    const problem = await syntaxError(this.session, tabId, clean);
    if (problem) throw new NsmError('INVALID_ARGS', `The initScript cannot run: ${problem}`);
    const res = await this.session.sendCommand<{ identifier: string }>(tabId, 'Page.addScriptToEvaluateOnNewDocument', {
      source: `if (${isOnSite(site)}) {\n${clean}\n}`,
    });
    const list = this.initScripts.get(tabId) || [];
    list.push({ identifier: res.identifier, sourcePreview: clean.slice(0, 120) });
    this.initScripts.set(tabId, list);
    return { identifier: res.identifier, site, activeInitScripts: list.length };
  }

  tabsWithInitScripts(): number[] {
    return [...this.initScripts.keys()];
  }

  async clearInitScripts(tabId: number) {
    const list = this.initScripts.get(tabId) || [];
    if (list.length > 0) await noteAgentCode(tabId);
    for (const item of list) {
      await this.session.sendCommand(tabId, 'Page.removeScriptToEvaluateOnNewDocument', {
        identifier: item.identifier,
      }).catch(() => {});
    }
    this.initScripts.delete(tabId);
    return { cleared: list.length };
  }
}
