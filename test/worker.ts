import assert from 'node:assert/strict';
import { after } from 'node:test';
import type { Approval } from '../extension-src/background/security/approvals.ts';
import type { ApprovalDecision } from '../extension-src/shared/messages.ts';
import { installFakeChrome } from './fake-chrome.ts';

/** Lets everything that waits for a fake answer go on; works with mocked timers too. */
export async function settle(rounds = 40) {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
}

/** The hub is never contacted: a test must not reach the one the developer uses. */
export class NoSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = NoSocket.CONNECTING;
  send() {}
  close() {}
}

/** A service worker just ends. Here its long timers would hold the test process. */
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((act: () => void, ms = 0, ...rest: []) => {
  const timer = realSetTimeout(act, ms, ...rest);
  return ms > 5000 ? timer.unref() : timer;
}) as typeof setTimeout;

/** Starts the real service worker over a chrome kept in memory. Its state is global, so once per test file. */
export async function startWorker(prepare: (browser: ReturnType<typeof installFakeChrome>) => void = () => {}) {
  const browser = installFakeChrome();
  Object.assign(globalThis, { WebSocket: NoSocket });
  prepare(browser);
  await import('../extension-src/background/service-worker.ts');
  await settle();
  /** Chrome has ended the worker and starts it for an event, which does not wait: only what is in the storage is left. */
  const restart = async () => {
    browser.listeners.clear();
    await import(`../extension-src/background/service-worker.ts?start=${Math.random()}`);
  };

  /** A message from the extension's own page or, with a tab, from the page in it. */
  const ask = (message: { type: string; [field: string]: unknown }, sender: object = {}) =>
    new Promise<Record<string, unknown>>((resolve) => {
      for (const listener of browser.listeners.get('runtime.onMessage') || []) {
        (listener as (m: unknown, s: unknown, reply: (r: never) => void) => unknown)(message, { id: 'self', url: 'chrome-extension://self/popup.html', ...sender }, resolve);
      }
    });
  /** What the person is asked right now. */
  const questions = () => (browser.toExtension.filter((m) => m.type === 'APPROVAL_QUEUE_UPDATED').at(-1)?.approvals ?? []) as Approval[];
  /** Waits for the next question and answers it. */
  const answer = async (decision: ApprovalDecision): Promise<Approval> => {
    for (let i = 0; i < 20 && questions().length === 0; i++) await settle();
    const [question] = questions();
    assert.ok(question, 'nobody was asked');
    await ask({ type: 'UI_RESOLVE_APPROVAL', requestId: question.requestId, decision });
    return question;
  };
  // Ends the sessions, or their timers would keep the test process alive.
  after(() => ask({ type: 'UI_EMERGENCY_STOP' }));
  return {
    ...browser,
    restart,
    ask,
    questions,
    answer,
    call: async (sessionId: string, tool: string, args: object = {}) => {
      const { result, error } = await ask({ type: 'POPUP_EXECUTE_TOOL', sessionId, tool, arguments: args });
      if (error) throw new Error(String(error));
      return result as Record<string, unknown>;
    },
    sounds: () => browser.toExtension.filter((m) => m.type === 'PLAY_NOTIFICATION_SOUND').map((m) => m.kind),
  };
}
