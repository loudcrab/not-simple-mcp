import { noteAgentCode } from '../page-marks.ts';
import type { CdpSession } from './session.ts';

/** Scripts that run before the page's own. */
export class InitScripts {
  private readonly session: CdpSession;
  private readonly initScripts = new Map<number, { identifier: string; sourcePreview: string }[]>();

  constructor(session: CdpSession) {
    this.session = session;
    session.onTabClosed((tabId) => this.initScripts.delete(tabId));
  }

  async addInitScript(tabId: number, source: string) {
    const clean = String(source || '').trim();
    if (!clean) throw new Error('initScript source cannot be empty');
    await this.session.ensureAttached(tabId);
    const res = await this.session.sendCommand<{ identifier: string }>(tabId, 'Page.addScriptToEvaluateOnNewDocument', {
      source: clean,
    });
    const list = this.initScripts.get(tabId) || [];
    list.push({ identifier: res.identifier, sourcePreview: clean.slice(0, 120) });
    this.initScripts.set(tabId, list);
    return { identifier: res.identifier, activeInitScripts: list.length };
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
