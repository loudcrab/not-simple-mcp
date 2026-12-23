import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ImageCache } from '../extension-src/background/tools/context.ts';
import type { GifFrame } from '../extension-src/shared/messages.ts';
import { openBrowser } from './sites.ts';

const MB = 1024 * 1024;
const picture = 'A'.repeat(10 * MB);

async function recording() {
  const env = openBrowser({ sites: () => '<input name="q"><input name="pw" type="password">' });
  const tabId = await env.openTab('https://shop.example/');
  Object.assign(env.cdp, { captureScreenshot: async () => ({ base64: picture, dataUrl: `data:image/png;base64,${picture}` }) });
  let frames: GifFrame[] = [];
  const { sendMessage } = env.fake.runtime;
  env.fake.runtime.sendMessage = async (message) => {
    if (message.type !== 'GENERATE_GIF') return sendMessage(message);
    frames = message.frames as GifFrame[];
    return { success: true, base64: '', frameCount: frames.length, width: 1, height: 1, byteLength: 1 };
  };
  const gif = (action: string) => env.call<{ frameCount: number; note?: string }>('gif_creator', { tabId, action, download: false });
  const type = (field: string, text: string) => {
    env.pageOf(tabId).document.querySelector<HTMLElement>(`[name=${field}]`)?.focus();
    return env.call('computer', { tabId, action: 'type', text });
  };
  return { gif, type, sent: () => frames };
}

test('a long GIF recording stays small enough for the encoder and says what is missing', async () => {
  const { gif, type, sent } = await recording();
  await gif('start_recording');
  for (let i = 0; i < 8; i++) await type('q', `step ${i}`);
  const stopped = await gif('stop_recording');
  assert.match(stopped.note ?? '', /6 later steps are missing/);
  assert.match((await gif('export')).note ?? '', /6 later steps are missing/);
  // Chrome refuses a message over 64 MB.
  assert.ok(sent().reduce((sum, { dataUrl }) => sum + dataUrl.length, 0) < 64 * MB);
  assert.deepEqual(sent().map(({ label }) => label), ['Start recording', 'Type "step 0"', 'Type "step 1"', 'Completed']);

  await gif('start_recording');
  assert.equal((await gif('stop_recording')).note, undefined);
});

test('a typed password is not written on a frame', async () => {
  const { gif, type, sent } = await recording();
  await gif('start_recording');
  await type('pw', 'hunter2');
  await gif('export');
  assert.deepEqual(sent().map(({ label }) => label), ['Start recording', 'Type 7 characters']);
});

test('an address in the trace has no token in it', async () => {
  const { call, openTab } = openBrowser({ sites: () => '<title>Shop</title>' });
  const tabId = await openTab('https://shop.example/?access_token=q-tok-1&lang=en');
  await call('get_page_text', { tabId });
  const { jsonl } = await call<{ jsonl: string }>('session_trace', { action: 'export_jsonl' });
  assert.match(jsonl, /lang=en/);
  assert.doesNotMatch(jsonl, /q-tok-1/);
});

test('kept screenshots have a limit in bytes, and one copy each', () => {
  const images = new ImageCache();
  const ids = Array.from({ length: 10 }, () => images.add({ base64: picture, dataUrl: `data:image/png;base64,${picture}` } as { base64: string }));
  const kept = ids.filter((id) => images.get(id));
  assert.deepEqual(kept, ids.slice(-6));
  assert.deepEqual(Object.keys(images.get(ids[9]) ?? {}), ['base64']);
  const huge = images.add({ base64: 'A'.repeat(70 * MB) });
  assert.ok(images.get(huge), 'the newest one always stays');
  assert.equal(images.get(ids[9]), undefined);
});
