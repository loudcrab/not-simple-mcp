import { after } from 'node:test';
import { EXTENSION_ID, WebSocket } from '../mcp-server/test/hub-helpers.ts';
import { NoSocket } from './worker.ts';

/** Every connection the extension has opened, the last one at the end. */
export const sockets: BrowserSocket[] = [];

/** The WebSocket of Chrome: it names the extension as the origin, and a refused connection is an event and not a crash. */
export class BrowserSocket extends WebSocket {
  constructor(url: string) {
    super(url, { origin: `chrome-extension://${EXTENSION_ID}` });
    this.on('error', () => {});
    sockets.push(this);
  }
}
Object.assign(globalThis, { WebSocket: BrowserSocket });

/** A service worker just ends. Here its search for the hub would hold the test process. */
after(() => void Object.assign(globalThis, { WebSocket: NoSocket }));
