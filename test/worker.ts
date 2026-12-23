import { after } from 'node:test';
import { installFakeChrome } from './fake-chrome.ts';

/** Lets everything that waits for a fake answer go on; works with mocked timers too. */
export async function settle(rounds = 40) {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
}

/** The hub is never contacted: a test must not reach the one the developer uses. */
class NoSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = NoSocket.CONNECTING;
  send() {}
  close() {}
}

/** Starts the real service worker over a chrome kept in memory. Its state is global, so once per test file. */
export async function startWorker(prepare: (browser: ReturnType<typeof installFakeChrome>) => void = () => {}) {
  const browser = installFakeChrome();
  Object.assign(globalThis, { WebSocket: NoSocket });
  prepare(browser);
  await import('../extension-src/background/service-worker.ts');
  await settle();

  /** A message from the extension's own page or, with a tab, from the page in it. */
  const ask = (message: { type: string; [field: string]: unknown }, sender: object = {}) =>
    new Promise<Record<string, unknown>>((resolve) => {
      for (const listener of browser.listeners.get('runtime.onMessage') || []) {
        (listener as (m: unknown, s: unknown, reply: (r: never) => void) => unknown)(message, { id: 'self', url: 'chrome-extension://self/popup.html', ...sender }, resolve);
      }
    });
  // Ends the sessions, or their timers would keep the test process alive.
  after(() => ask({ type: 'UI_EMERGENCY_STOP' }));
  return {
    ...browser,
    ask,
    call: async (sessionId: string, tool: string, args: object = {}) => {
      const { result, error } = await ask({ type: 'POPUP_EXECUTE_TOOL', sessionId, tool, arguments: args });
      if (error) throw new Error(String(error));
      return result as Record<string, unknown>;
    },
    sounds: () => browser.toExtension.filter((m) => m.type === 'PLAY_NOTIFICATION_SOUND').map((m) => m.kind),
  };
}
