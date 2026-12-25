import { NsmError } from '../../../protocol/errors.ts';
import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { findTextField } from '../../page/protected-field.ts';
import type { TabCall } from '../dispatch.ts';
import { guardForms, runInPage } from '../in-page.ts';
import { holdSecret, openPageWith, type PageMark, pageIn, releaseSecret } from '../page-marks.ts';
import { PendingAnswers } from '../pending-answers.ts';
import type { ToolContext } from './context.ts';
import { ensureAccessibilityScript } from './page-scripts.ts';

const ANSWER_TIMEOUT_MS = 5 * 60_000;

type Outcome = 'filled' | 'closed' | 'page_changed' | 'timeout';
/** Everything the window has to show and where it has to write. The value itself never comes here. */
type Form = PageMark & { ref: string; label: string; agentName: string };

const refusal = (why: string) => new NsmError('SECURITY_BLOCKED', `SecurityBlockedError: The form did not open. ${why}`);

/**
 * A person types a secret for a field in a window of the extension. The window writes it into the page itself: the value
 * does not pass through the service worker, messages, storage or the hub, and the agent only learns that the field is filled.
 */
export class ProtectedInput {
  private readonly answers = new PendingAnswers<Outcome>();
  private readonly forms = new Map<string, { form: Form; windowId?: number }>();

  constructor(private readonly ctx: ToolContext) {}

  registerListeners() {
    const end = (outcome: Outcome, which: (open: { form: Form; windowId?: number }) => boolean) => {
      for (const [id, open] of this.forms) if (which(open)) this.answers.answer(id, outcome);
    };
    chrome.windows.onRemoved.addListener((windowId) => end('closed', (open) => open.windowId === windowId));
    chrome.tabs.onRemoved.addListener((tabId) => end('page_changed', ({ form }) => form.tabId === tabId));
    chrome.webNavigation.onCommitted.addListener(({ tabId, frameId, documentId }) =>
      end('page_changed', ({ form }) => frameId === 0 && form.tabId === tabId && form.documentId !== documentId)
    );
  }

  formOf = (requestId: string): Form | null => this.forms.get(requestId)?.form ?? null;

  done = (requestId: string, filled: boolean) => this.answers.answer(requestId, filled ? 'filled' : 'page_changed');

  async ask(args: ToolArgs<'protected_input'>, { tabId, tab, session, call }: TabCall) {
    if (!args.ref && !args.selector) throw new NsmError('INVALID_ARGS', 'InvalidArgsError: protected_input: pass ref or selector');
    await ensureAccessibilityScript(tabId);
    const field = await runInPage(tabId, findTextField, args.ref || null, args.selector || null);
    if (!field || field.error !== undefined) throw new Error(field?.error || `No field for ${args.ref || args.selector}`);
    const page = await pageIn(tabId);
    if (!page) throw new Error('This page cannot be filled');

    // Held before the check, so code that starts meanwhile is either seen here or refused there.
    const isNew = holdSecret(page);
    try {
      await this.assertNobodyWatches(page, tab.url || '');
      await guardForms(tabId);
    } catch (err) {
      if (isNew) releaseSecret(page);
      throw err;
    }

    const requestId = crypto.randomUUID();
    const open: { form: Form; windowId?: number } = {
      form: { ...page, ref: field.ref, label: field.label, agentName: session.agentName || session.baseTitle || session.sessionId },
    };
    this.forms.set(requestId, open);
    let isExplained = false;
    try {
      const answer = this.answers.wait(requestId, ANSWER_TIMEOUT_MS, 'timeout', call);
      const url = `protected-input.html?id=${requestId}`;
      open.windowId = (await chrome.windows.create({ url, type: 'popup', width: 440, height: 440, focused: true }))?.id;
      const outcome = await this.ctx.tabGroups.whileWaiting(session.sessionId, tabId, answer);
      call.throwIfStopped();
      isExplained = outcome === 'timeout' || outcome === 'page_changed';
      if (outcome === 'closed') throw new NsmError('PERMISSION_DENIED', 'PermissionDeniedError: The person closed the form. Nothing was filled in.');
      if (outcome === 'timeout') throw new NsmError('TIMEOUT', 'TimeoutError: Nobody filled in the form in 5 minutes.');
      if (outcome === 'page_changed') throw new NsmError('CANCELLED', 'CancelledError: The page or the field changed, so nothing was filled in. Find the field again.');
      return { status: 'filled', note: 'You cannot read the value. Go on with the page, for example press its sign-in button.' };
    } finally {
      this.forms.delete(requestId);
      this.answers.answer(requestId, 'closed');
      // The window itself tells the person that nothing was filled in, and waits for "Close".
      if (open.windowId !== undefined && !isExplained) await chrome.windows.remove(open.windowId).catch(() => {});
    }
  }

  /** Code that is already in the page would see the value arrive. */
  private async assertNobodyWatches({ tabId, origin }: PageMark, url: string) {
    const { cdp, userscripts } = this.ctx;
    if (cdp.listNetworkRoutes(tabId).length > 0) throw refusal('This tab has network_intercept routes. Clear them and reload the page.');
    if (cdp.listLogpoints(tabId).length > 0) throw refusal('This tab has logpoints. Clear them and reload the page.');
    for (const id of cdp.tabsWithInitScripts()) {
      if (id !== tabId && (await pageIn(id))?.origin !== origin) continue;
      throw refusal(`Your initScript runs in tab ${id}. Call navigate there with clearInitScripts: true.`);
    }
    const { scripts } = await userscripts.list({ url });
    const active = scripts.filter((s) => s.enabled && s.matchesCurrentTab).map((s) => `'${s.name}'`);
    if (active.length > 0) throw refusal(`Userscripts run on this page and could read the field: ${active.join(', ')}. Ask the person to turn them off here, or to type on the page.`);
    const watched = await openPageWith('code', origin);
    if (watched) throw refusal(`Your code ran on this site in tab ${watched.tabId}. Reload that page, then try again.`);
  }
}
