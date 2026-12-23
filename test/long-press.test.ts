import assert from 'node:assert/strict';
import test from 'node:test';
import type { ToolContext } from '../extension-src/background/tools/context.ts';
import { InputTools } from '../extension-src/background/tools/input.ts';
import type { ReadTools } from '../extension-src/background/tools/read.ts';

function setup(failOn = '') {
  const sent: { type: string; at: number }[] = [];
  Object.assign(globalThis, { chrome: { tabs: { sendMessage: async () => {} } } });
  const ctx = {
    cdp: {
      scaleCoordinateToViewport: (_tabId: number, point: number[]) => point,
      sendCommand: async (_tabId: number, _method: string, { type }: { type: string }) => {
        if (type === failOn) throw new Error('detached');
        sent.push({ type, at: Date.now() });
      },
    },
    gif: { record: async () => {} },
  } as unknown as ToolContext;
  const read = { maybeAttachActionSnapshot: async (_t: number, _s: unknown, out: object) => out } as unknown as ReadTools;
  return { sent, input: new InputTools(ctx, read) };
}

const press = { action: 'long_press', coordinate: [5, 6], duration: 0.2 } as const;

test('a long press holds the button for the given time', async () => {
  const { sent, input } = setup();
  const out = await input.handleComputer({ sessionId: 's' }, 1, { ...press, coordinate: [5, 6] });
  assert.deepEqual(sent.map((e) => e.type), ['mouseMoved', 'mousePressed', 'mouseReleased']);
  assert.ok(sent[2].at - sent[1].at >= 190, 'released too early');
  assert.equal((out as { duration?: number }).duration, 0.2);
});

test('a long press that could not be sent is an error, not an ordinary click', async () => {
  const { input } = setup('mousePressed');
  await assert.rejects(input.handleComputer({ sessionId: 's' }, 1, { ...press, coordinate: [5, 6] }), /detached/);
});
