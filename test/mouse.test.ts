import assert from 'node:assert/strict';
import test from 'node:test';
import { type BrowserOptions, openBrowser } from './browser.ts';

const LAYOUT = { '#ok': [10, 10, 100, 20], '#off': [10, 50, 100, 20], '#set': [10, 90, 100, 20], '#aria': [10, 130, 100, 20], '#far': [10, 5000, 100, 20], '#gone': [-500, 10, 20, 20] } as const;
const PAGE = `<button id="ok">Save</button><button id="off" disabled><b>Pay</b></button><fieldset disabled><input id="set"></fieldset>
  <button id="aria" aria-disabled="true">Next</button><button id="far">Far</button><div id="gone">Gone</div>`;
const open = (options: BrowserOptions = {}) => openBrowser(PAGE, { layout: LAYOUT as never, ...options });

test('a click outside the visible page or on a disabled control is an error and sends nothing', async () => {
  const { call, page, sent } = open();
  const inputs = () => sent.filter((c) => c.method.startsWith('Input.'));
  for (const coordinate of [[-1, 5], [5, 700], [1000, 5], [5, 5000]]) {
    for (const action of ['left_click', 'hover', 'right_click', 'long_press', 'scroll'] as const) {
      await assert.rejects(call('computer', { action, coordinate }), /outside the visible page, which is 1000x700/, `${action} ${coordinate}`);
    }
  }
  await assert.rejects(call('computer', { action: 'left_click', ref: page.refOf('#gone') }), /outside the visible page/);
  await assert.rejects(call('computer', { action: 'left_click', coordinate: [60, 60] }), /<button> "Pay", which is disabled/);
  await assert.rejects(call('computer', { action: 'double_click', ref: page.refOf('#off') }), /disabled/);
  await assert.rejects(call('computer', { action: 'left_click', coordinate: [60, 100] }), /disabled/);
  assert.deepEqual(inputs(), []);
});

test('what can be clicked is clicked, and a mark that the page may ignore it is passed on', async () => {
  const { call, page, clicks } = open();
  assert.equal('warning' in (await call('computer', { action: 'left_click', ref: page.refOf('#ok') })), false);
  assert.match((await call('computer', { action: 'left_click', coordinate: [60, 140] })).warning, /"Next".*aria-disabled/);
  await call('computer', { action: 'left_click', ref: page.refOf('#far') });
  assert.deepEqual(clicks(), [[60, 20], [60, 140], [60, 350]]);
  await call('computer', { action: 'hover', coordinate: [60, 60] });
});

test('scroll takes 0 as 0, 3 as the default, and starts in the middle of any window', async () => {
  const { call, mouse } = open({ screen: { width: 500, height: 300 } });
  await call('computer', { action: 'scroll', scroll_amount: 0 });
  await call('computer', { action: 'scroll' });
  await call('computer', { action: 'scroll', scroll_direction: 'left', scroll_amount: 1, coordinate: [7, 8] });
  assert.deepEqual(mouse('mouseWheel').map(({ x, y, deltaX, deltaY }) => [x, y, deltaX, deltaY]), [[250, 150, 0, 0], [250, 150, 0, 360], [7, 8, -120, 0]]);
});

test('when Chrome loses the press nobody knows whether the page saw it: no second click', async () => {
  for (const failing of ['mousePressed', 'mouseReleased']) {
    const { call, document } = open({
      reply: (_method, { type }) => {
        if (type === failing) throw new Error('Detached while handling command.');
      },
    });
    let clicked = 0;
    document.getElementById('ok')?.addEventListener('click', () => clicked++);
    await assert.rejects(call('computer', { action: 'left_click', coordinate: [60, 20] }), /Detached/);
    assert.equal(clicked, 0);
  }
});

test('when Chrome takes no mouse input at all, the page gets one click', async () => {
  const { call, document } = open({
    reply: (_method, { type }) => {
      if (type === 'mouseMoved') throw new Error('refused');
    },
  });
  let clicked = 0;
  document.getElementById('ok')?.addEventListener('click', () => clicked++);
  await call('computer', { action: 'left_click', coordinate: [60, 20] });
  assert.equal(clicked, 1);
});

const BOXES = { '#card': [10, 10, 50, 50], '#zone': [200, 10, 100, 100], '#text': [400, 10, 50, 50], '#low': [10, 2000, 50, 50] } as const;

/** A page with a card and a zone; `native` is whether Chrome turns the mouse input into a real drag. */
function board({ native, accepts = true }: { native: boolean; accepts?: boolean }) {
  const events: string[] = [];
  const browser = openBrowser('<div id="card" draggable="true">Card</div><div id="zone">Zone</div><p id="text">text</p><div id="low">Low</div>', {
    layout: BOXES as never,
    reply: (_method, { type }) => {
      if (!native || type !== 'mouseReleased') return;
      fire('#card', 'dragstart');
      if (fire('#zone', 'dragover')) fire('#zone', 'drop');
      fire('#card', 'dragend');
    },
  });
  const { document, window } = browser.page;
  const fire = (selector: string, type: string) =>
    !(document.querySelector(selector) as Element).dispatchEvent(new window.DragEvent(type as never, { bubbles: true, cancelable: true }));
  for (const type of ['dragstart', 'drop']) document.addEventListener(type, (e) => events.push(`${type}:${(e.target as Element).id}`));
  if (accepts) document.getElementById('zone')?.addEventListener('dragover', (e) => e.preventDefault());
  return { ...browser, events, drag: (from: string, to: string) => browser.call('computer', { action: 'left_click_drag', start_ref: browser.page.refOf(from), ref: browser.page.refOf(to) }) };
}

test('a dragged element is dropped once, whether Chrome started the drag or not', async () => {
  for (const native of [true, false]) {
    const { drag, events } = board({ native });
    assert.equal((await drag('#card', '#zone')).dropped, true);
    assert.deepEqual(events, ['dragstart:card', 'drop:zone'], `native: ${native}`);
  }
});

test('a drop nothing took is said, and an element that is moved with the mouse alone is not a drop', async () => {
  for (const native of [true, false]) {
    const { drag, events } = board({ native, accepts: false });
    const out = await drag('#card', '#zone');
    assert.equal(out.dropped, false);
    assert.match(out.warning, /nothing at the destination took the drop/);
    assert.deepEqual(events, ['dragstart:card']);
  }
  const { drag, events } = board({ native: false });
  assert.equal('dropped' in (await drag('#text', '#zone')), false);
  assert.deepEqual(events, []);
});

test('a drag between elements that do not fit into the window together is an error', async () => {
  const { drag, clicks } = board({ native: false });
  await assert.rejects(drag('#card', '#low'), /outside the visible page/);
  assert.deepEqual(clicks(), []);
});
