import type { CdpSession } from './session.ts';

interface DialogRecord {
  type: string;
  message: string;
  defaultPrompt: string;
  url: string;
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

  constructor(session: CdpSession) {
    this.session = session;
    session.onTabEvent((tabId, method, params) => {
      if (method === 'Page.javascriptDialogOpening') this.handleOpening(tabId, params);
    });
    session.onTabClosed((tabId) => {
      this.beforeUnloadState.delete(tabId);
      this.dialogPolicies.delete(tabId);
      this.lastDialogs.delete(tabId);
    });
  }

  private handleOpening(tabId: number, event: DialogEvent) {
    const dialogType = event.type || 'alert';
    const dialogRecord: DialogRecord = {
      type: dialogType,
      message: event.message || '',
      defaultPrompt: event.defaultPrompt || '',
      url: event.url || '',
      timestamp: Date.now(),
      handled: false,
    };
    this.lastDialogs.set(tabId, dialogRecord);

    if (dialogType === 'beforeunload') {
      const state = this.beforeUnloadState.get(tabId);
      if (state) {
        state.triggered = true;
        state.message = event.message || 'Page has unsaved changes (beforeunload).';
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
    if (policy) {
      dialogRecord.handled = true;
      chrome.debugger
        .sendCommand({ tabId }, 'Page.handleJavaScriptDialog', {
          accept: Boolean(policy.accept),
          promptText: policy.promptText,
        })
        .catch(() => {});
    }
  }

  setDialogPolicy(tabId: number, { accept = true, promptText }: DialogAnswer = {}) {
    this.dialogPolicies.set(tabId, { accept: Boolean(accept), promptText });
    return { tabId, policy: this.dialogPolicies.get(tabId) };
  }

  async respondToDialog(tabId: number, { accept = true, promptText }: DialogAnswer = {}) {
    await this.session.ensureAttached(tabId);
    await this.session.sendCommand(tabId, 'Page.handleJavaScriptDialog', {
      accept: Boolean(accept),
      promptText,
    });
    const last = this.lastDialogs.get(tabId);
    if (last) last.handled = true;
    return { tabId, responded: true, accept: Boolean(accept) };
  }

  getLastDialog(tabId: number) {
    return this.lastDialogs.get(tabId) || null;
  }

  forgetLast(tabId: number) {
    this.lastDialogs.delete(tabId);
  }
}
