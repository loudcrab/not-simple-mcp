import assert from 'node:assert/strict';
import test from 'node:test';
import { openBrowser } from './browser.ts';

const FORM = `
  <input id="n" type="number" value="1" max="100"><input id="d" type="date"><input id="c" type="color" value="#112233">
  <input id="r" type="range" min="0" max="10" value="4"><input id="email" type="email">
  <input id="short" maxlength="5" value="old"><textarea id="t"></textarea>
  <input id="off" disabled value="old"><fieldset disabled><input id="inOff" value="old"></fieldset><input id="ro" readonly value="old">
  <select id="s"><option value="r">Red</option><option value="g">Green</option><option value="b" disabled>Blue</option></select>
  <input id="ok" type="checkbox"><input id="r1" type="radio" name="g" value="one" checked><input id="r2" type="radio" name="g" value="two">
  <button id="sw" role="switch" aria-checked="false">Dark</button><button id="b">Save</button><input id="f" type="file">
  <div id="div">text</div><div id="rich" contenteditable="true"></div><input id="secret" type="password">`;

function form(html = FORM) {
  const browser = openBrowser(html);
  const { document } = browser.page;
  const field = (id: string) => document.getElementById(id) as unknown as HTMLInputElement & HTMLSelectElement;
  const fired: string[] = [];
  for (const type of ['input', 'change', 'click']) document.addEventListener(type, (e) => fired.push(`${type}:${(e.target as Element).id}`), true);
  return { ...browser, document, field, fired, fill: (id: string, value: string | number | boolean) => browser.call('form_input', { selector: `#${id}`, value }) };
}

test('a value the field cannot take is an error, and the page stays as it was', async () => {
  const { fill, field, fired } = form();
  const refused: [string, string | number | boolean, RegExp][] = [
    ['n', 'abc', /a number/],
    ['n', '1,5', /a number/],
    ['d', '31.12.2026', /YYYY-MM-DD/],
    ['c', 'red', /#rrggbb/],
    ['r', 50, /from 0 to 10/],
    ['short', 'too long', /at most 5 characters/],
    ['off', 'x', /disabled/],
    ['inOff', 'x', /disabled/],
    ['ro', 'x', /read-only/],
    ['s', 'Purple', /no option "Purple".*"Red", "Green"/],
    ['s', 'Blue', /disabled/],
    ['ok', 'maybe', /true or false/],
    ['r1', false, /another one/],
    ['b', 'x', /click it/],
    ['f', 'x', /file_upload/],
    ['div', 'x', /not a form field/],
  ];
  const before = refused.map(([id]) => [field(id).value, field(id).checked, field(id).selectedIndex]);
  for (const [id, value, message] of refused) await assert.rejects(fill(id, value), message, `${id} = ${value}`);
  assert.deepEqual(refused.map(([id]) => [field(id).value, field(id).checked, field(id).selectedIndex]), before);
  assert.deepEqual(fired, []);
});

test('a missing value and a wrong selector are named', async () => {
  const { call } = form();
  await assert.rejects(call('form_input', { selector: '#n' }), /value is required/);
  await assert.rejects(call('form_input', { selector: 'a[', value: 'x' }), /'a\[' is not a valid CSS selector/);
});

test('good values are written once', async () => {
  const { fill, field, fired } = form();
  for (const [id, value, expected] of [['n', 5, '5'], ['d', '2026-12-31', '2026-12-31'], ['c', '#FF0000', '#ff0000'], ['r', 7, '7'], ['short', 'abc', 'abc'], ['t', 'a\nb', 'a\nb'], ['s', 'Green', 'g'], ['s', 'r', 'r'], ['s', ' green ', 'g']] as const) {
    fired.length = 0;
    await fill(id, value);
    assert.equal(field(id).value, expected);
    assert.deepEqual(fired, [`input:${id}`, `change:${id}`]);
  }
  await fill('rich', 'Hello');
  assert.equal(field('rich').textContent, 'Hello');
});

test('a checkbox is clicked once when it has to change, and not at all when it does not', async () => {
  const { fill, field, fired } = form();
  await fill('ok', true);
  assert.deepEqual(fired, ['click:ok', 'input:ok', 'change:ok']);
  await fill('ok', 'true');
  assert.equal(fired.length, 3);
  await fill('ok', 'no');
  assert.equal(field('ok').checked, false);
  await fill('r2', 'two');
  assert.deepEqual([field('r1').checked, field('r2').checked], [false, true]);
});

test('a switch made by the page is clicked, and it is an error when it stays as it was', async () => {
  const { fill, field, document } = form();
  await assert.rejects(fill('sw', true), /did not accept the click, it is still off/);
  document.getElementById('sw')?.addEventListener('click', (e) => (e.target as Element).setAttribute('aria-checked', 'true'));
  await fill('sw', true);
  assert.equal(field('sw').getAttribute('aria-checked'), 'true');
});

test('what the page does to the value is seen', async () => {
  const { fill, field, document } = form();
  const on = (id: string, change: (el: HTMLInputElement) => void) =>
    document.getElementById(id)?.addEventListener('input', () => queueMicrotask(() => change(field(id))));
  on('t', (el) => { el.value = 'only this'; });
  await fill('t', 'x').then((out) => assert.equal(out.value, 'only this'));
  on('n', (el) => { el.value = '1'; });
  await assert.rejects(fill('n', 7), /did not keep the value, it shows "1"/);
  on('s', (el) => { (el as unknown as HTMLSelectElement).selectedIndex = 0; });
  await assert.rejects(fill('s', 'Green'), /did not keep the choice, it shows "Red"/);
  on('secret', (el) => { el.value = ''; });
  await assert.rejects(fill('secret', 'hunter2'), (err: Error) => /did not keep the value\./.test(err.message) && !err.message.includes('hunter2'));
  on('rich', (el) => { el.textContent = ''; });
  await assert.rejects(fill('rich', 'Hello'), /action="type"/);
});

test('an editor with a model of its own gets the text and the emptying as an event, and may draw it later', async () => {
  const { fill, field } = form();
  const editor = field('rich');
  let model = 'old';
  editor.textContent = model;
  editor.addEventListener('beforeinput', (event) => {
    event.preventDefault();
    const { inputType, data } = event as unknown as InputEvent;
    if (!editor.ownerDocument.getSelection()?.containsNode(editor.firstChild as Node)) return;
    if (inputType === 'insertText' && data) model = data;
    if (inputType === 'deleteContentBackward') model = '';
    setTimeout(() => { editor.textContent = model; }, 60);
  });
  await fill('rich', 'new text');
  assert.deepEqual([model, editor.textContent], ['new text', 'new text']);
  await fill('rich', '');
  assert.deepEqual([model, editor.textContent], ['', '']);
});

test('a line end of Windows is one line break, in an editor and in the length of a text', async () => {
  const { fill, field } = form();
  let model = '';
  field('rich').addEventListener('beforeinput', (event) => {
    event.preventDefault();
    model = field('rich').textContent = (event as unknown as InputEvent).data ?? '';
  });
  await fill('rich', 'one\r\ntwo\rthree');
  assert.equal(model, 'one\ntwo\nthree');
  field('t').maxLength = 3;
  assert.equal((await fill('t', 'a\r\nb')).value, undefined);
  assert.equal(field('t').value, 'a\nb');
});

test('an editor that keeps its text is an error, for emptying too', async () => {
  const { fill, field } = form();
  field('rich').textContent = 'fixed';
  field('rich').addEventListener('beforeinput', (event) => event.preventDefault());
  await assert.rejects(fill('rich', 'new'), /did not keep the text/);
  await assert.rejects(fill('rich', ''), /is not empty/);
});

test('what else an editor shows is not its text, and what the page adds to the text is told', async () => {
  const { fill, field } = form();
  const editor = field('rich');
  const hint = '<span contenteditable="false">Type here</span>';
  let after = hint;
  editor.addEventListener('input', () => editor.insertAdjacentHTML('beforeend', after));
  assert.equal((await fill('rich', '')).value, undefined);
  after = '!';
  assert.equal((await fill('rich', 'Hello')).value, 'Hello!');
});

test('an editor is written by the command of the browser, where the page gives it the focus', async () => {
  const { fill, field, document } = form();
  const editor = field('rich');
  const commands: unknown[][] = [];
  document.execCommand = (...args: unknown[]) => {
    commands.push(args);
    editor.textContent = String(args[2]);
    return true;
  };
  editor.tabIndex = 0;
  await fill('rich', 'Hello');
  await fill('rich', '');
  assert.deepEqual(commands, [['insertText', false, 'Hello'], ['delete', false, '']]);
  editor.addEventListener('focus', () => field('t').focus());
  field('t').focus();
  await fill('rich', 'Again');
  assert.equal(commands.length, 2);
  assert.equal(editor.textContent, 'Again');
});

test('a value that keeps the form from being sent is reported with the reason', async () => {
  const { fill } = form();
  assert.ok((await fill('email', 'not an address')).invalid);
  assert.ok((await fill('n', 500)).invalid);
  assert.equal('invalid' in (await fill('email', 'a@b.example')), false);
});

test('a batch says which field failed and how many are filled, and does not submit', async () => {
  const { call, field, clicks, page } = form();
  const submitRef = page.refOf('#b');
  const fields = [{ selector: '#n', value: 5 }, { selector: '#off', value: 'x' }, { selector: '#t', value: 'y' }];
  await assert.rejects(call('form_input', { fields, submitRef }), /Field 2 of 3 \(#off\).*disabled.*filled before it: 1/);
  assert.equal(field('n').value, '5');
  assert.deepEqual(clicks(), []);
});

test('a submit that fails after filling says that the value is in', async () => {
  const { call, page } = form('<input id="n"><button id="go" disabled>Go</button>');
  await assert.rejects(call('form_input', { selector: '#n', value: 'x', submitRef: page.refOf('#go') }), /is filled in, but the form was not submitted.*disabled/);
});

test('fields named in words are found strictly', async () => {
  const { call, field } = form('<label>First name <input id="a"></label><label>Last name <input id="b"></label><button>Name</button>');
  await call('form_input', { fields: [{ query: 'last name', value: 'X' }] });
  assert.equal(field('b').value, 'X');
  await assert.rejects(call('form_input', { fields: [{ query: 'middle name', value: 'X' }] }), /could not find "middle name".*First name/);
  assert.equal(field('a').value, '');
});

const file = (name: string, mimeType?: string) => ({ name, mimeType, base64: 'eA==' });

test('files that the input does not take are refused', async () => {
  const { call, page, document, fired } = form(`<input id="one" type="file" accept="image/*,.pdf"><input id="many" type="file" multiple>
    <input id="dead" type="file" disabled><label id="l">Photo <input id="inner" type="file"></label><p id="p">text</p>`);
  const upload = (id: string, ...files: object[]) => call('file_upload', { ref: page.refOf(`#${id}`), files } as never);
  await assert.rejects(upload('one', file('a.png', 'image/png'), file('b.png', 'image/png')), /takes one file, 2 were given/);
  await assert.rejects(upload('one', file('a.txt', 'text/plain')), /takes image\/\*,\.pdf, not a\.txt \(text\/plain\)/);
  await assert.rejects(upload('dead', file('a.txt')), /disabled/);
  await assert.rejects(upload('p', file('a.txt')), /<p> does not take dropped files\. File inputs on the page: \[ref_\d+\] accept="image\/\*,\.pdf"/);
  await assert.rejects(upload('p', file('a.txt')), new RegExp(page.refOf('#many')));
  assert.deepEqual(fired, []);
  for (const [id, target, name, type] of [['one', 'one', 'a.png', 'image/png'], ['one', 'one', 'a.PDF', 'application/pdf'], ['l', 'inner', 'a.txt', 'text/plain']]) {
    assert.equal((await upload(id, file(name, type))).mode, 'input_files');
    assert.equal((document.getElementById(target) as unknown as { files: File[] }).files[0].name, name);
  }
  assert.equal((await upload('many', file('a.txt'), file('b.txt'))).count, 2);
});

test('a drop zone gets the files only when it takes drops, and an image goes the same way', async () => {
  const { call, page, document } = openBrowser('<div id="zone">Drop here</div><p id="p">text</p>', { layout: { '#zone': [0, 0, 100, 100], '#p': [0, 200, 100, 20] } });
  const events: string[] = [];
  for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) document.addEventListener(type, (e) => events.push(`${type}:${(e.target as Element).id}`));
  document.getElementById('zone')?.addEventListener('dragover', (e) => e.preventDefault());
  const put = (target: object) => call('upload_image', { base64Data: 'eA==', ...target });
  assert.equal((await put({ coordinate: [50, 50] })).mode, 'drop_at_coordinate');
  assert.equal((await put({ ref: page.refOf('#zone') })).mode, 'drop_on_ref');
  assert.equal(events.filter((e) => e === 'drop:zone').length, 2);
  await assert.rejects(put({ coordinate: [50, 210] }), /<p> does not take dropped files\. There is no file input/);
  await assert.rejects(put({ coordinate: [5000, 50] }), /outside the visible page/);
  assert.equal(events.includes('drop:p'), false);
});

test('a JPEG picture is uploaded as a JPEG', async () => {
  const { call, document, page } = openBrowser('<input type="file" accept="image/jpeg">');
  const ref = page.refOf('input');
  const input = document.querySelector('input') as HTMLInputElement;
  await call('upload_image', { ref, base64Data: '/9j/4AAQ' });
  assert.deepEqual([...(input.files ?? [])].map((file) => [file.name, file.type]), [['image.jpeg', 'image/jpeg']]);
  await assert.rejects(call('upload_image', { ref, base64Data: 'iVBORw0K' }), /takes image\/jpeg/);
});
