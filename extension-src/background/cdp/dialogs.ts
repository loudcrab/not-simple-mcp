import { REDACTED } from '../../shared/sensitive.ts';
import { addressForLog, holdsSecret } from '../page-marks.ts';
import { holderOf, type PageDialog, withTimeout } from '../running-call.ts';
import { isDangerous } from '../security/risky-words.ts';
import type { CdpSession } from './session.ts';

export interface DialogRecord extends PageDialog {
  /** "OK" does what the words of the dialog say, and a button with these words is asked about. An alert only tells something. */
  isRisky: boolean;
  timestamp: number;
  handled: boolean;
}
type DialogEvent = Partial<Pick<DialogRecord, 'type' | 'message' | 'defaultPrompt' | 'url'>>;

interface DialogAnswer {
  accept?: boolean;
  promptText?: string;
}

/** alert, confirm, prompt and beforeunload. */
export class Dialogs {
  private readonly session: CdpSession;
  /** Set while a navigation runs, so an unsaved-changes dialog blocks or passes it. */
  readonly beforeUnloadState = new Map<number, { force: boolean; triggered: boolean; message: string }>();
  private readonly dialogPolicies = new Map<number, DialogAnswer>();
  private readonly lastDialogs = new Map<number, DialogRecord>();
  /** Exact URL of the last dialog (not returned), so path-level block rules still match when `url` is redacted. */
  private readonly lastDialogUrls = new Map<number, string>();

  constructor(session: CdpSession) {
    this.session = session;
    session.held.register('dialog policy', this.dialogPolicies);
    session.onTabEvent((tabId, method, params) => {
      if (method === 'Page.javascriptDialogOpening') this.handleOpening(tabId, params);
      if (method === 'Page.javascriptDialogClosed') this.markHandled(tabId);
    });
    session.onDetached((tabId) => this.markHandled(tabId));
    session.onTabClosed((tabId) => {
      this.beforeUnloadState.delete(tabId);
      this.lastDialogs.delete(tabId);
      this.lastDialogUrls.delete(tabId);
    });
  }

  private handleOpening(tabId: number, event: DialogEvent) {
    const dialogType = event.type || 'alert';
    const shown = (text = '') => (text && holdsSecret(tabId) ? REDACTED : text);
    const dialogRecord: DialogRecord = {
      type: dialogType,
      message: shown(event.message),
      defaultPrompt: shown(event.defaultPrompt),
      url: addressForLog(tabId, event.url),
      isRisky: dialogType !== 'alert' && isDangerous(event.message || ''),
      timestamp: Date.now(),
      handled: false,
    };
    this.lastDialogs.set(tabId, dialogRecord);
    this.lastDialogUrls.set(tabId, event.url || '');

    if (dialogType === 'beforeunload') {
      const state = this.beforeUnloadState.get(tabId);
      if (state) {
        state.triggered = true;
        state.message = shown(event.message) || 'Page has unsaved changes (beforeunload).';
        dialogRecord.handled = true;
        chrome.debugger
          .sendCommand({ tabId }, 'Page.handleJavaScriptDialog', {
            accept: Boolean(state.force),
          })
          .catch(() => {});
        return;
      }
    }

    const policy = this.dialogPolicies.get(tabId);
    if (policy && !(policy.accept && dialogRecord.isRisky && this.session.asksBeforeRisk())) {
      dialogRecord.handled = true;
      chrome.debugger
        .sendCommand({ tabId }, 'Page.handleJavaScriptDialog', {
          accept: Boolean(policy.accept),
          promptText: policy.promptText,
        })
        .catch(() => {});
      return;
    }
    holderOf(tabId)?.stopForDialog(dialogRecord);
  }

  private markHandled(tabId: number) {
    const last = this.lastDialogs.get(tabId);
    if (last) last.handled = true;
  }

  /** The dialog the page is showing right now. */
  getOpenDialog(tabId: number): DialogRecord | null {
    const last = this.lastDialogs.get(tabId);
    return last && !last.handled ? last : null;
  }

  async setDialogPolicy(tabId: number, { accept = true, promptText }: DialogAnswer = {}) {
    // Only the debugger tells that a dialog opens.
    await this.session.ensureAttached(tabId);
    this.dialogPolicies.set(tabId, { accept: Boolean(accept), promptText });
    return { tabId, policy: this.dialogPolicies.get(tabId) };
  }

  async respondToDialog(tabId: number, { accept = true, promptText }: DialogAnswer = {}) {
    await withTimeout(
      'Page.handleJavaScriptDialog',
      10_000,
      this.session.sendRaw(tabId, 'Page.handleJavaScriptDialog', { accept: Boolean(accept), promptText })
    );
    this.markHandled(tabId);
    return { tabId, responded: true, accept: Boolean(accept) };
  }

  async getLastDialog(tabId: number) {
    const last = this.lastDialogs.get(tabId);
    if (!last) return null;
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    const actualUrl = this.lastDialogUrls.get(tabId) || last.url || tab?.url;
    if (!tab || this.session.closedSite({ ...tab, url: actualUrl })) return null;
    return last;
  }

  forgetLast(tabId: number) {
    this.lastDialogs.delete(tabId);
    this.lastDialogUrls.delete(tabId);
  }
}
