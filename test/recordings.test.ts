import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import { ImageCache } from '../extension-src/background/tools/context.ts';
import { createUiApi, routeMessages } from '../extension-src/background/ui-api.ts';
import type { GifFrame } from '../extension-src/shared/messages.ts';
import { openBrowser } from './sites.ts';

const MB = 1024 * 1024;
const picture = 'A'.repeat(10 * MB);

async function recording(shot = picture) {
  const env = openBrowser({ sites: () => '<input name="q"><input name="pw" type="password">' });
  const tabId = await env.openTab('https://shop.example/');
  Object.assign(env.cdp, { captureScreenshot: async () => ({ base64: shot, dataUrl: `data:image/png;base64,${shot}` }) });
  let frames: GifFrame[] = [];
  const { sendMessage } = env.fake.runtime;
  env.fake.runtime.sendMessage = async (message) => {
    if (message.type !== 'GENERATE_GIF') return sendMessage(message);
    frames = message.frames as GifFrame[];
    return { success: true, base64: 'R0lGODlh', frameCount: frames.length, width: 1, height: 1, byteLength: 1 };
  };
  const gif = (action: string, args: object = { download: false }) =>
    env.call<{ frameCount: number; note?: string }>('gif_creator', { tabId, action, ...args });
  const type = (field: string, text: string) => {
    env.pageOf(tabId).document.querySelector<HTMLElement>(`[name=${field}]`)?.focus();
    return env.call('computer', { tabId, action: 'type', text });
  };
  return { ...env, gif, type, sent: () => frames };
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

test('a GIF goes to its page through memory, once, and takes no room in the storage', async () => {
  const { gif, executor, tabs, areas } = await recording();
  await gif('start_recording');
  await gif('export', { filename: 'flow.gif' });
  assert.deepEqual(Object.keys(areas.local).filter((key) => /gif/i.test(key)), []);
  const { url } = [...tabs.values()].find((tab) => tab.url?.includes('gif_viewer.html'))!;
  const { search } = new URL(url!);

  const route = routeMessages(createUiApi({ toolExecutor: executor } as unknown as Parameters<typeof createUiApi>[0]));
  const askFrom = (from: string) => (message: unknown) => new Promise((reply) => route(message, { id: 'self', url: from } as chrome.runtime.MessageSender, reply));
  assert.deepEqual(await askFrom('https://shop.example/')({ type: 'UI_TAKE_GIF', id: search.slice(4) }), { ok: false, error: 'Unauthorized message sender' });

  const source = path.join(import.meta.dirname, '../extension-src/gif_viewer.ts');
  const code = buildSync({ entryPoints: [source], bundle: true, write: false, format: 'iife' }).outputFiles[0].text;
  const show = async () => {
    const { window } = new JSDOM('<p id="hint"></p><div id="content"></div>', { runScripts: 'outside-only', url: `https://extension.test/gif_viewer.html${search}` });
    Object.assign(window, { chrome: { runtime: { sendMessage: askFrom('chrome-extension://self/gif_viewer.html') } }, NsmI18n: { init: async () => {}, t: (key: string) => key } });
    window.URL.createObjectURL = () => 'blob:gif';
    window.eval(code);
    await new Promise((r) => setTimeout(r, 20));
    return window.document;
  };
  const page = await show();
  assert.deepEqual([page.title, page.querySelector('a')?.download, page.querySelector('img')?.src], ['flow.gif', 'flow.gif', 'blob:gif']);
  assert.equal(page.getElementById('hint')!.hidden, false);
  const again = await show();
  assert.equal(again.querySelector('.error')?.textContent, 'gif_not_found');
  assert.equal(again.getElementById('hint')!.hidden, true, 'there is no picture to click');
});

test('a second start of a trace or of a video is an error, and the first one goes on', async () => {
  let isTracing = false;
  let refuse = '';
  const env = openBrowser({
    sites: () => '<title>Shop</title>',
    debug: (method) => {
      if (method === refuse) throw new Error('Tracing is not started');
      if (method === 'Tracing.start') {
        if (isTracing) throw new Error('Tracing has already been started (possibly in another tab).');
        isTracing = true;
      }
      if (method === 'Tracing.end') {
        isTracing = false;
        queueMicrotask(() => env.emit(tabId, 'Tracing.tracingComplete', {}));
      }
      return {};
    },
  });
  const tabId = await env.openTab('https://shop.example/');
  const trace = (action: string) => env.call<{ status: string }>('performance_audit', { tabId, action });
  await trace('start_trace');
  await assert.rejects(trace('start_trace'), /already been started/);
  assert.equal((await trace('stop_trace')).status, 'trace_stopped');

  // A stop that Chrome refuses does not lock the tab.
  await trace('start_trace');
  [refuse, isTracing] = ['Tracing.end', false];
  await assert.rejects(trace('stop_trace'), /not started/);
  refuse = '';
  assert.equal((await trace('start_trace')).status, 'trace_started');

  const encoders: string[] = [];
  const { sendMessage } = env.fake.runtime;
  env.fake.runtime.sendMessage = async (message) => {
    if (!message.type.startsWith('SCREENCAST_')) return sendMessage(message);
    encoders.push(message.type);
    return { success: true, base64: 'AAAA', byteLength: 3 };
  };
  const video = (mode: string) => env.call<{ status: string }>('capture_page', { tabId, mode });
  await video('screencast_start');
  await assert.rejects(video('screencast_start'), /screencast_stop/);
  assert.equal((await video('screencast_stop')).status, 'screencast_stopped');
  assert.deepEqual(encoders, ['SCREENCAST_START', 'SCREENCAST_STOP']);
  await video('screencast_start');
});

test('a large PDF or video is given only for a file or when it is asked for, and a refused video is not lost', async () => {
  let bytes = 300 * 1024;
  const env = openBrowser({ sites: () => '<title>Shop</title>', debug: (method) => (method === 'Page.printToPDF' ? { data: 'A'.repeat((bytes / 3) * 4) } : {}) });
  const tabId = await env.openTab('https://shop.example/');
  const { sendMessage } = env.fake.runtime;
  let stops = 0;
  env.fake.runtime.sendMessage = async (message) => {
    if (!message.type.startsWith('SCREENCAST_')) return sendMessage(message);
    if (message.type === 'SCREENCAST_STOP') stops++;
    return { success: true, base64: `video ${stops}`, byteLength: bytes };
  };
  const capture = (mode: string, args: object = {}) => env.call<{ base64: string; byteLength: number }>('capture_page', { tabId, mode, ...args });
  const toFile = { savePath: 'C:/tmp/page.pdf' };

  await assert.rejects(capture('pdf'), /PDF has 300 KB.*savePath.*includeBase64/);
  for (const args of [toFile, { includeBase64: true }]) assert.equal((await capture('pdf', args)).byteLength, bytes);

  await capture('screencast_start');
  await assert.rejects(capture('screencast_stop'), /video has 300 KB.*Call again/);
  assert.equal((await capture('screencast_stop', toFile)).base64, 'video 1');
  await assert.rejects(capture('screencast_stop', toFile), /No active screencast/);
  await capture('screencast_start');
  await assert.rejects(capture('screencast_stop'), /300 KB/);
  await capture('screencast_start');
  assert.equal((await capture('screencast_stop', toFile)).base64, 'video 3', 'a new recording takes the place of the one before');

  bytes = 150 * 1024;
  assert.equal((await capture('pdf')).byteLength, bytes);
  await capture('screencast_start');
  assert.equal((await capture('screencast_stop')).base64, 'video 4');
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

test('a GIF shows what was typed into a plain field, never what went into a password or card field', async () => {
  const { gif, sent, call, pageOf, tabs } = await recording('A');
  const tabId = [...tabs.values()].findLast((tab) => tab.url === 'https://shop.example/')?.id as number;
  const { document, window } = pageOf(tabId);
  window.customElements.define('my-pay', class extends window.HTMLElement {});
  const root = document.body.appendChild(document.createElement('my-pay')).attachShadow({ mode: 'closed' });
  root.innerHTML = '<input id="city"><input id="pw" type="password"><input id="card" autocomplete="cc-number">';
  await gif('start_recording');
  for (const id of ['city', 'pw', 'card']) {
    root.querySelector<HTMLElement>(`#${id}`)?.focus();
    await call('computer', { tabId, action: 'type', text: `text-${id}` });
  }
  await gif('stop_recording');
  await gif('export');
  assert.deepEqual(sent().map(({ label }) => label).slice(1, -1), ['Type "text-city"', 'Type 7 characters', 'Type 9 characters']);
});

test('a video that did not fit is kept through a pause and a refused recording, and not for the next agent', async () => {
  let isRefusing = false;
  let isFilmed = false;
  const env = openBrowser({
    sites: () => '<p>x</p>',
    debug: (method) => {
      if (method.endsWith('Screencast')) isFilmed = method === 'Page.startScreencast';
      if (isRefusing && method === 'Page.startScreencast') throw new Error('Not allowed');
      return {};
    },
  });
  const tabId = await env.openTab('https://shop.example/');
  let made = 0;
  const { sendMessage } = env.fake.runtime;
  env.fake.runtime.sendMessage = async (message) => {
    if (!message.type.startsWith('SCREENCAST_')) return sendMessage(message);
    return message.type === 'SCREENCAST_STOP' ? { success: true, base64: `video ${++made}`, byteLength: 300 * 1024 } : { success: true };
  };
  // As in service-worker.ts.
  Object.assign(env.tabGroups, { onTabsQuiet: (ids: number[], options: { ended: boolean }) => env.cdp.detachMany(ids, options) });
  const capture = (mode: string, args: object = {}) => env.call<{ base64: string }>('capture_page', { tabId, mode, ...args });
  const stop = () => capture('screencast_stop', { includeBase64: true });
  const refuse = async () => {
    await capture('screencast_start');
    await assert.rejects(capture('screencast_stop'), /300 KB/);
  };

  await refuse();
  env.tabGroups.scheduleIdle('s', 5);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(env.cdp.attachedTabs.has(tabId), false);
  assert.equal((await stop()).base64, 'video 1');

  await refuse();
  isRefusing = true;
  await assert.rejects(capture('screencast_start'), /Not allowed/);
  assert.equal((await stop()).base64, 'video 2');

  isRefusing = false;
  await refuse();
  env.tabGroups.scheduleIdle('s', 5);
  await new Promise((resolve) => setTimeout(resolve, 60));
  await env.cdp.detachMany([tabId], { ended: true });
  await assert.rejects(stop(), /No active screencast/);

  // The person puts the tab into the group of another agent, with a video that is made or one that is still recorded.
  for (const begin of [refuse, () => capture('screencast_start')]) {
    await begin();
    for (const next of ['other', 's']) {
      const { groupId } = await env.tabGroups.getOrCreateSessionTabContext(next, { displayName: next });
      await env.fake.tabs.group({ tabIds: [tabId], groupId });
      await new Promise((resolve) => setTimeout(resolve, 30));
      await assert.rejects(env.call('capture_page', { tabId, mode: 'screencast_stop', includeBase64: true }, next), /No active screencast/, next);
    }
    assert.equal(isFilmed, false);
  }
});

test('a video whose tab is closed, or whose agent is done, is not kept, also while it is being made', async () => {
  for (const isBeingMade of [true, false]) for (const isClosed of [true, false]) {
    const env = openBrowser({ sites: () => '<p>x</p>' });
    const tabId = await env.openTab('https://shop.example/');
    const leave = async () => { await (isClosed ? env.fire('tabs.onRemoved', tabId, {}) : env.cdp.detachMany([tabId], { ended: true })); };
    env.fake.runtime.sendMessage = async ({ type }: { type: string }) => {
      if (type === 'SCREENCAST_STOP' && isBeingMade) await leave();
      return { success: true, base64: 'video', byteLength: 300 * 1024 };
    };
    const capture = (mode: 'screencast_start' | 'screencast_stop', args: object = {}) => env.call('capture_page', { tabId, mode, ...args });
    await capture('screencast_start');
    await assert.rejects(capture('screencast_stop'), /300 KB/);
    if (!isBeingMade) await leave();
    await assert.rejects(capture('screencast_stop', { includeBase64: true }), /No active screencast/, `${isBeingMade} ${isClosed}`);
  }
});

test('a video belongs to the session that started it, also on a shared tab or during a move', async () => {
  const startEnv = async (reply?: (msg: { type: string }) => Promise<unknown>) => {
    const env = openBrowser({ sites: () => '<p>secret</p>' });
    Object.assign(env.tabGroups, {
      onTabsQuiet: (ids: number[], options: { ended: boolean }) => env.cdp.detachMany(ids, options),
    });
    env.tabGroups.registerListeners();
    const tabId = await env.openTab('https://shop.example/');
    const { sendMessage } = env.fake.runtime;
    env.fake.runtime.sendMessage = async (msg) =>
      !msg.type.startsWith('SCREENCAST_')
        ? sendMessage(msg)
        : reply
          ? reply(msg)
          : msg.type === 'SCREENCAST_STOP'
            ? { success: true, base64: 'VIDEO_A', byteLength: 300 * 1024 }
            : { success: true };
    return { env, tabId };
  };

  // Kept video on a shared tab: another session cannot take it, the owner still can.
  {
    const { env, tabId } = await startEnv();
    await env.call('capture_page', { tabId, mode: 'screencast_start' }, 's');
    await assert.rejects(env.call('capture_page', { tabId, mode: 'screencast_stop' }, 's'), /300 KB/);
    await env.tabGroups.grantSharedTab('other', tabId, { displayName: 'Other' });
    await assert.rejects(env.call('capture_page', { tabId, mode: 'screencast_stop', includeBase64: true }, 'other'), /No active screencast/);
    const own = await env.call<{ base64: string }>('capture_page', { tabId, mode: 'screencast_stop', includeBase64: true }, 's');
    assert.equal(own.base64, 'VIDEO_A');
  }

  // Live recording on a shared tab: another session cannot stop it or take it, and the owner's recording goes on.
  {
    const { env, tabId } = await startEnv();
    await env.call('capture_page', { tabId, mode: 'screencast_start' }, 's');
    await env.tabGroups.grantSharedTab('other', tabId, { displayName: 'Other' });
    await assert.rejects(env.call('capture_page', { tabId, mode: 'screencast_stop', includeBase64: true }, 'other'), /No active screencast/);
    const own = await env.call<{ base64: string }>('capture_page', { tabId, mode: 'screencast_stop', includeBase64: true }, 's');
    assert.equal(own.base64, 'VIDEO_A');
  }

  // Shared tab taken out of the owner's group: the other session still cannot take the video.
  {
    const { env, tabId } = await startEnv();
    await env.call('capture_page', { tabId, mode: 'screencast_start' }, 's');
    await assert.rejects(env.call('capture_page', { tabId, mode: 'screencast_stop' }, 's'), /300 KB/);
    await env.tabGroups.grantSharedTab('other', tabId, { displayName: 'Other' });
    await env.fake.tabs.ungroup(tabId);
    await new Promise((r) => setTimeout(r, 20));
    await assert.rejects(env.call('capture_page', { tabId, mode: 'screencast_stop', includeBase64: true }, 'other'), /No active screencast/);
  }

  // Tab moved to another group while the encoder is still starting: the recording is aborted and not left for the other session.
  {
    let moved = false;
    const { env, tabId } = await startEnv(async (msg) => {
      if (msg.type === 'SCREENCAST_START' && !moved) {
        moved = true;
        const { groupId } = await env.tabGroups.getOrCreateSessionTabContext('other', { displayName: 'Other' });
        await env.fake.tabs.group({ tabIds: [tabId], groupId });
      }
      return msg.type === 'SCREENCAST_STOP' ? { success: true, base64: 'RACE_A', byteLength: 50 * 1024 } : { success: true };
    });
    await assert.rejects(env.call('capture_page', { tabId, mode: 'screencast_start' }, 's'), /aborted|moved/i);
    await new Promise((r) => setTimeout(r, 20));
    await assert.rejects(env.call('capture_page', { tabId, mode: 'screencast_stop', includeBase64: true }, 'other'), /No active screencast/);
  }
});

test('a failed stop does not poison later stops, and normal tab updates keep a recording', async () => {
  const env = openBrowser({ sites: () => '<p>x</p>' });
  Object.assign(env.tabGroups, {
    onTabsQuiet: (ids: number[], options: { ended: boolean }) => env.cdp.detachMany(ids, options),
  });
  env.tabGroups.registerListeners();
  const tabId = await env.openTab('https://shop.example/');
  let failStop = false;
  const { sendMessage } = env.fake.runtime;
  env.fake.runtime.sendMessage = async (msg) => {
    if (!msg.type.startsWith('SCREENCAST_')) return sendMessage(msg);
    if (msg.type === 'SCREENCAST_STOP') {
      return failStop ? { success: false, error: 'Encoder crashed' } : { success: true, base64: 'KEPT', byteLength: 300 * 1024 };
    }
    return { success: true };
  };

  // Normal tabs.onUpdated without a group change does not drop an active recording or kept video.
  await env.call('capture_page', { tabId, mode: 'screencast_start' });
  await env.fire('tabs.onUpdated', tabId, { title: 'New title' }, await env.fake.tabs.get(tabId));
  await assert.rejects(env.call('capture_page', { tabId, mode: 'screencast_stop' }), /300 KB/);
  await env.fire('tabs.onUpdated', tabId, { status: 'complete' }, await env.fake.tabs.get(tabId));
  assert.equal((await env.call<{ base64: string }>('capture_page', { tabId, mode: 'screencast_stop', includeBase64: true })).base64, 'KEPT');

  // An encoder failure during stop is not cached in finished.
  failStop = true;
  await env.call('capture_page', { tabId, mode: 'screencast_start' });
  await assert.rejects(env.call('capture_page', { tabId, mode: 'screencast_stop' }), /Encoder crashed/);
  await assert.rejects(env.call('capture_page', { tabId, mode: 'screencast_stop' }), /No active screencast/);
});

test('a GIF recording does not go with its tab to another agent', async () => {
  const { call, gif, fake, tabGroups, tabs } = await recording('A');
  const tabId = [...tabs.values()].findLast((tab) => tab.url === 'https://shop.example/')?.id as number;
  for (const mode of ['active', 'stopped'] as const) {
    await gif('start_recording');
    if (mode === 'stopped') await gif('stop_recording');
    for (const next of ['other', 's']) {
      const { groupId } = await tabGroups.getOrCreateSessionTabContext(next, { displayName: next });
      await fake.tabs.group({ tabIds: [tabId], groupId });
      await new Promise((resolve) => setTimeout(resolve, 20));
      const stopped = await call<{ status: string; frameCount: number }>('gif_creator', { tabId, action: 'stop_recording' }, next);
      assert.deepEqual([stopped.status, stopped.frameCount], ['not_recording', 0], `${mode} -> ${next}`);
      await assert.rejects(call('gif_creator', { tabId, action: 'export', download: false }, next), /No GIF frames/, `${mode} -> ${next}`);
    }
  }
});

test('a GIF recording belongs to the session that started it, also on a shared tab, on close, and across awaits', async () => {
  const env = openBrowser({ answer: () => 'allow_once', sites: () => '<p>x</p>' });
  await env.permissions.saveSettings({ allowedDomains: ['shop.example'] });
  const { id: sharedTabId } = await env.fake.tabs.create({ url: 'https://shop.example/', groupId: -1 } as never);
  await env.tabGroups.grantSharedTab('agent-1', sharedTabId as number, { adoptIntoGroup: false });

  let pauseShot: (() => void) | null = null;
  let delayNextShot = false;
  Object.assign(env.cdp, {
    captureScreenshot: async () => {
      if (delayNextShot) {
        delayNextShot = false;
        await new Promise<void>((r) => (pauseShot = r));
      }
      return { base64: 'UE5H', dataUrl: 'data:image/png;base64,UE5H' };
    },
  });
  let pauseEncode: (() => void) | null = null;
  let delayNextEncode = false;
  const { sendMessage } = env.fake.runtime;
  env.fake.runtime.sendMessage = async (msg) => {
    if (msg.type === 'GENERATE_GIF') {
      if (delayNextEncode) {
        delayNextEncode = false;
        await new Promise<void>((r) => (pauseEncode = r));
      }
      return { success: true, base64: 'R0lG', frameCount: 1, width: 1, height: 1, byteLength: 3 };
    }
    return sendMessage(msg);
  };

  // B44 & B47: another session cannot record frames into or clear agent-1's active GIF recording on the same tab.
  await env.call('gif_creator', { tabId: sharedTabId, action: 'start_recording' }, 'agent-1');
  const gifRecorder = (env.executor as unknown as { ctx: { gif: { record: (t: number, meta: { label: string }, s?: string) => Promise<void>; handle: (t: number, a: { action: 'clear' }, s?: string) => Promise<unknown> } } }).ctx.gif;
  await gifRecorder.record(sharedTabId as number, { label: 'agent-2-click' }, 'agent-2');
  await gifRecorder.handle(sharedTabId as number, { action: 'clear' }, 'agent-2');
  const stoppedOwn = await env.call<{ status: string; frameCount: number }>('gif_creator', { tabId: sharedTabId, action: 'stop_recording' }, 'agent-1');
  assert.deepEqual([stoppedOwn.status, stoppedOwn.frameCount], ['recording_stopped', 2], 'B44/B47: agent-2 must neither append frames nor clear agent-1 recording (1 start + 1 stop = 2)');

  // P2-12: shared tab (groupId === -1) handed from agent-1 to agent-2 does NOT pass GIF frames.
  await env.call('gif_creator', { tabId: sharedTabId, action: 'start_recording' }, 'agent-1');
  await env.call('tabs_manage_mcp', { action: 'close_group' }, 'agent-1');
  await env.tabGroups.grantSharedTab('agent-2', sharedTabId as number, { adoptIntoGroup: false });
  await assert.rejects(
    env.call('gif_creator', { tabId: sharedTabId, action: 'export', download: false, includeBase64: true }, 'agent-2'),
    /No GIF frames/
  );
  const stoppedOther = await env.call<{ status: string; frameCount: number }>('gif_creator', { tabId: sharedTabId, action: 'stop_recording' }, 'agent-2');
  assert.deepEqual([stoppedOther.status, stoppedOther.frameCount], ['not_recording', 0]);

  // Post-await ownership checks (WARNING 1 parts 17-20): tab closed or forgotten mid-stop / mid-export / mid-record.
  const tabId = await env.openTab('https://shop.example/');
  await env.call('gif_creator', { tabId, action: 'start_recording' });
  delayNextShot = true;
  const stopP = env.call<{ status: string; frameCount: number }>('gif_creator', { tabId, action: 'stop_recording' });
  while (!pauseShot) await new Promise((r) => setTimeout(r, 5));
  await env.fake.tabs.remove(tabId);
  (pauseShot as () => void)();
  const stopRes = await stopP;
  assert.deepEqual([stopRes.status, stopRes.frameCount], ['not_recording', 0]);

  const tabId2 = await env.openTab('https://shop.example/');
  await env.call('gif_creator', { tabId: tabId2, action: 'start_recording' });
  delayNextEncode = true;
  const expP = env.call('gif_creator', { tabId: tabId2, action: 'export', download: false });
  while (!pauseEncode) await new Promise((r) => setTimeout(r, 5));
  await env.fire('tabs.onRemoved', tabId2, {});
  (pauseEncode as () => void)();
  await assert.rejects(expP, /No GIF frames/);

  // Post-await ownership check in record(): if the recording is forgotten while capturing a frame, the late frame is dropped.
  const tabId3 = await env.openTab('https://shop.example/');
  await env.call('gif_creator', { tabId: tabId3, action: 'start_recording' });
  delayNextShot = true;
  pauseShot = null;
  const clickP = env.call('computer', { tabId: tabId3, action: 'left_click', coordinate: [5, 5] });
  while (!pauseShot) await new Promise((r) => setTimeout(r, 5));
  env.executor.forgetGif(tabId3);
  (pauseShot as () => void)();
  await clickP;
  await assert.rejects(env.call('gif_creator', { tabId: tabId3, action: 'export', download: false }), /No GIF frames/);
});

test('exported gif_viewer tab counts as the agent own tab, while a user tab stays protected', async () => {
  const { call, gif, fake, tabGroups, tabs } = await recording('A');
  tabGroups.registerListeners();
  const findViewer = () => [...tabs.values()].find((tab) => tab.url?.includes('gif_viewer.html'));

  // 1. Exported gif_viewer.html can be closed with close_tabs without forceCloseShared.
  await gif('start_recording');
  await gif('export', { filename: 'one.gif' });
  const viewer1 = findViewer();
  assert.ok(viewer1?.id, 'gif_viewer.html tab should be opened');
  await call('tabs_manage_mcp', { action: 'close_tabs', tabId: viewer1.id });
  assert.equal(tabs.has(viewer1.id), false, 'gif_viewer.html tab must be closed by close_tabs');

  // 2. A user-owned tab added to the group stays protected on close_tabs and close_group.
  const userShared = await fake.tabs.create({ url: 'https://shop.example/personal', groupId: -1 } as never);
  await tabGroups.grantSharedTab('s', userShared.id as number, { adoptIntoGroup: true });
  const userAdopted = await fake.tabs.create({ url: 'https://shop.example/adopted', groupId: -1 } as never);
  await call('tabs_manage_mcp', { action: 'adopt_tab', tabId: userAdopted.id });

  await assert.rejects(
    call('tabs_manage_mcp', { action: 'close_tabs', tabId: userShared.id }),
    /shared by the user or taken over from them/
  );
  await assert.rejects(
    call('tabs_manage_mcp', { action: 'close_tabs', tabId: userAdopted.id }),
    /shared by the user or taken over from them/
  );
  assert.equal(tabs.has(userShared.id as number), true);
  assert.equal(tabs.has(userAdopted.id as number), true);

  // 3. On close_group, a freshly exported gif_viewer.html tab is closed while both user tabs are ungrouped and kept open.
  await gif('start_recording');
  await gif('export', { filename: 'two.gif' });
  const viewer2 = findViewer();
  assert.ok(viewer2?.id, 'second gif_viewer.html tab should be opened');

  const closed = await call<{ closedTabs: number; ungroupedTabs: number }>('tabs_manage_mcp', { action: 'close_group' });
  assert.equal(tabs.has(viewer2.id), false, 'gif_viewer.html tab must be closed by close_group');
  assert.equal(tabs.has(userShared.id as number), true, 'shared user tab must remain open after close_group');
  assert.equal(tabs.has(userAdopted.id as number), true, 'adopted user tab must remain open after close_group');
  assert.equal(tabs.get(userShared.id as number)?.groupId, -1);
  assert.equal(tabs.get(userAdopted.id as number)?.groupId, -1);
  assert.equal(closed.ungroupedTabs, 2);
  assert.equal(closed.closedTabs, 2);
});
