import type { SessionInfo } from '../extension-src/background/dispatch.ts';
import type { ToolContext } from '../extension-src/background/tools/context.ts';
import { InputTools } from '../extension-src/background/tools/input.ts';
import { ReadTools } from '../extension-src/background/tools/read.ts';
import { chromeWith, openPage } from './page.ts';

export interface Command {
  method: string;
  params: Record<string, unknown>;
}

/** Records the CDP commands of a tool. `reply` answers one, or throws to make it fail. */
export function fakeCdp(reply: (method: string, params: Record<string, unknown>) => unknown = () => ({})) {
  const sent: Command[] = [];
  const of = (method: string, type: RegExp) => sent.filter((c) => c.method === method && type.test(String(c.params.type)));
  return {
    sent,
    mouse: () => of('Input.dispatchMouseEvent', /Pressed/).map((c) => [c.params.x, c.params.y]),
    keys: () => of('Input.dispatchKeyEvent', /down$/i).map((c) => c.params.key),
    keyEvents: () => of('Input.dispatchKeyEvent', /down$/i).map((c) => c.params),
    ensureAttached: async () => {},
    onTabClosed: () => {},
    scaleCoordinateToViewport: (_tab: number, [x, y]: number[]) => [x, y],
    sendCommand: async (_tab: number, method: string, params: Record<string, unknown> = {}) => {
      sent.push({ method, params });
      return reply(method, params);
    },
  };
}

export const SESSION = { sessionId: 's' } as SessionInfo;

export function inputTools(html: string, reply?: Parameters<typeof fakeCdp>[0]) {
  const page = openPage(html);
  const chrome = chromeWith(page);
  const cdp = fakeCdp(reply);
  const ctx = { cdp, gif: { record: async () => {} }, images: new Map() } as unknown as ToolContext;
  const read = new ReadTools();
  return { page, chrome, cdp, read, input: new InputTools(ctx, read) };
}
