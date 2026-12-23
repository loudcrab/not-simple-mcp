import assert from 'node:assert/strict';
import test from 'node:test';
import { openBrowser } from './browser.ts';
import { inputTools, SESSION } from './tools.ts';

/** What Chrome is told when an agent sends one key. */
const one = async (text: string, modifiers?: string) => {
  const { call, keys } = openBrowser('<input>');
  await call('computer', { action: 'key', text, modifiers });
  const [{ key, code, windowsVirtualKeyCode: vk, text: typed, modifiers: mask }] = keys();
  return [key, code, vk, typed, mask];
};

test('Enter carries the character that submits a form', async () => {
  assert.deepEqual(await one('Enter'), ['Enter', 'Enter', 13, '\r', 0]);
  for (const alias of ['enter', 'Return', 'RETURN']) assert.deepEqual(await one(alias), await one('Enter'));
  assert.equal((await one('ctrl+Enter'))[3], undefined);
});

test('names have aliases and symbols have their real key codes', async () => {
  assert.deepEqual(await one('Up'), ['ArrowUp', 'ArrowUp', 38, undefined, 0]);
  assert.deepEqual(await one('.'), ['.', 'Period', 190, '.', 0]);
  assert.deepEqual(await one('('), ['(', 'Digit9', 57, '(', 8]);
  assert.deepEqual(await one('+'), ['+', 'Equal', 187, '+', 8]);
  assert.deepEqual(await one('ctrl++'), ['+', 'Equal', 187, undefined, 2]);
  assert.deepEqual(await one('Shift+a'), ['A', 'KeyA', 65, 'A', 8]);
  assert.deepEqual(await one('A'), ['A', 'KeyA', 65, 'A', 8]);
  assert.deepEqual(await one('ctrl+a'), ['a', 'KeyA', 65, undefined, 2]);
  assert.deepEqual(await one('ж'), ['ж', '', 0, 'ж', 0]);
  assert.deepEqual(await one('ф', 'ctrl'), ['ф', '', 0, undefined, 2]);
});

test('an unknown key is an error and sends nothing', async () => {
  const { input, cdp } = inputTools('<input>');
  const key = (text: string) => input.handleComputer(SESSION, 1, { action: 'key', text });
  await assert.rejects(key('a NoSuchKey'), /Unknown key 'NoSuchKey'/);
  await assert.rejects(key('hyper+a'), /Unknown modifier/);
  await assert.rejects(key(''), /text is required/);
  assert.deepEqual(cdp.sent, []);
  await key('ctrl+a Delete');
  assert.deepEqual(cdp.keys(), ['a', 'Delete']);
});

test('Enter as a key and as submitKey reaches the page as a real Enter', async () => {
  const { input, cdp } = inputTools('<form><input id="q"></form>');
  await input.handleComputer(SESSION, 1, { action: 'key', text: 'Enter' });
  await input.handleFormInput(SESSION, 1, { selector: '#q', value: 'x', submitKey: 'Enter' });
  assert.deepEqual(cdp.keyEvents().map((k) => [k.type, k.text]), [['keyDown', '\r'], ['keyDown', '\r']]);
});
