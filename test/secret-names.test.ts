// "Is this the name of a secret" is asked in eight places. One table goes through the real way of every one of them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { WorkflowManager } from '../extension-src/background/workflow-manager.ts';
import { startWorkflowRecorder } from '../extension-src/page/workflow-recorder.ts';
import { openPage } from './page.ts';
import { openBrowser, type Options } from './sites.ts';

const SECRET = [
  ...['password', 'pwd', 'passcode', 'userPassword', 'token', 'accessToken', 'access_token', 'refresh_token', 'id_token', 'XSRF-TOKEN', 'csrfmiddlewaretoken'],
  ...['jwt', 'Authorization', 'auth', 'cookie', 'sessionId', 'PHPSESSID', 'connect.sid', 'apiKey', 'x-api-key', 'client_secret', 'privateKey', 'X-Amz-Signature'],
  ...['otp', 'cvv', 'cardNumber', 'card_number', 'pin_code', 'ssn', 'pin', 'one_time_code', 'newPassword2', 'user[password]', 'APIKey', 'IDToken', 'SMSPin', 'token-2'],
  // Cookies of a session.
  ...['session', '_session', 'laravel_session', 'session_id', 'JSESSIONID', 'ASP.NET_SessionId', '.AspNetCore.Session', 'SID', 'HSID', 'SSID', 'SAPISID', '__Secure-1PSID', '__Secure-1PSIDTS'],
  ...['__Secure-next-auth.session-token', 'csrftoken', 'remember_user_token', '_gh_sess', 'user_session', '__Host-user_session_same_site', 'auth_key', 'firebase:authUser:AIzaSyB1:[DEFAULT]'],
  ...['okta-token-storage', 'supabase.auth.token', '_oauth2_proxy', '.ASPXAUTH', 'sid_guard', 'connect.sid.sig'],
];
const ORDINARY = [
  ...['token_type', 'passwordRequired', 'expires_in', 'keyboard', 'monkey', 'author', 'sidebar', 'session_start', 'shipping_address', 'spinner', 'opinion', 'passenger_name', 'compass'],
  ...['key', 'primary_key', 'public-key', 'keyCode', 'authority', 'signature', 'emailSignature', 'cookieConsent', 'passport', 'tokenizer', 'secretary', 'discard_number_of', 'mapping', 'shopping', 'inside'],
  ...['possession', 'tokenExpiresAt', 'password_hint', 'cardholder', 'zip_code', 'country_code', 'promo-code', 'pinned', 'wifi_ssid', 'address2', 'description', 'pin_id', 'forgot-password-email', 'tokenAmount'],
];
const NAMES = [...SECRET, ...ORDINARY];
/** Secrets as a cookie, a header or a member. A field of a form with such a name asks for a meeting, a network or a consent. */
const NOT_IN_FORMS = ['cookie', 'connect.sid', 'connect.sid.sig', 'session', '_session', 'laravel_session', 'user_session', '.AspNetCore.Session', 'SID', 'HSID', 'SSID', 'SAPISID', '__Secure-1PSID', '__Secure-1PSIDTS'];
const FORM_WAYS = ['fields', 'form guard', 'recording'];
const valueOf = (name: string) => `value-${1000 + NAMES.indexOf(name)}`;
const MEMBERS = Object.fromEntries(NAMES.map((name) => [name, valueOf(name)]));
const SITE = 'https://shop.example/';

const inputs = (names: string[]) => names.map((name) => `<input name="${name}" value="${valueOf(name)}">`).join('');

async function site(html: string, debug?: Options['debug']) {
  const env = openBrowser({ sites: () => html, debug });
  const tabId = await env.openTab(SITE);
  const page = env.pageOf(tabId);
  return { ...env, tabId, page, call: <T = Record<string, unknown>>(tool: string, args: object = {}) => env.call<T>(tool, { tabId, ...args }) };
}

/** The recorder takes only what a person does, and events of a test are never that. */
function byPerson({ page }: Awaited<ReturnType<typeof site>>) {
  const listeners = new Map<string, (event: object) => void>();
  page.document.addEventListener = (type: string, listener: never) => void listeners.set(type, listener);
  return (type: string, target: Element | null, more: object = {}) => listeners.get(type)?.({ isTrusted: true, target, ...more });
}

interface Recorded {
  workflow: { id: string; stepCount: number; steps: { type: string; label?: string; value?: string; leftOut?: boolean; description?: string }[] };
}
async function record(env: Awaited<ReturnType<typeof site>>, act: (person: ReturnType<typeof byPerson>) => void) {
  const person = byPerson(env);
  // What the page tells the worker, as Chrome brings it.
  env.page.chrome.runtime.sendMessage = async (message) => env.workflows.recordIncomingStep(env.tabId, (message as { step: { type: string } }).step);
  await env.call('workflow_recorder', { action: 'start', name: 'Sign in' });
  act(person);
  await new Promise((r) => setTimeout(r, 20));
  return (await env.call<Recorded>('workflow_recorder', { action: 'stop' })).workflow;
}

/** Every way gives what the agent gets from it, or for the form guard the values it lets go. */
const WAYS: Record<string, () => Promise<unknown>> = {
  'network': async () => {
    const { call, emit, tabId } = await site('');
    await call('read_network_requests');
    emit(tabId, 'Network.requestWillBeSent', { requestId: '1', type: 'Fetch', request: { method: 'POST', url: SITE, headers: {}, postData: JSON.stringify(MEMBERS) } });
    return call('read_network_requests');
  },
  'headers': async () => {
    const { call, emit, tabId } = await site('');
    await call('read_network_requests');
    emit(tabId, 'Network.requestWillBeSent', { requestId: '1', type: 'Fetch', request: { method: 'GET', url: SITE, headers: MEMBERS } });
    return call('read_network_requests');
  },
  'console': async () => {
    const { call, emit, tabId } = await site('');
    await call('read_console_messages');
    emit(tabId, 'Runtime.consoleAPICalled', { type: 'log', args: [{ type: 'string', value: JSON.stringify(MEMBERS) }] });
    return call('read_console_messages');
  },
  'javascript_tool': async () => (await site('', (method) => (method === 'Runtime.evaluate' ? { result: { type: 'object', value: { deep: [MEMBERS] } } } : {}))).call('javascript_tool', { text: 'x' }),
  'cookies': async () => {
    const { call, fake } = await site('');
    Object.assign(fake, { cookies: { getAll: async () => NAMES.map((name) => ({ name, value: valueOf(name), domain: 'shop.example', path: '/' })) } });
    return call('storage_manager', { action: 'get_cookies' });
  },
  'storage': async () => {
    const { call, page } = await site('');
    for (const [name, value] of Object.entries(MEMBERS)) page.window.localStorage.setItem(name, value);
    return call('storage_manager', { action: 'get_storage' });
  },
  'props of a component': async () => {
    const { call, page } = await site('<button>Save</button>');
    // Only the first 15 members of an object are shown.
    const groups = Array.from({ length: Math.ceil(NAMES.length / 15) }, (_, i) => [`part${i}`, Object.fromEntries(Object.entries(MEMBERS).slice(i * 15, i * 15 + 15))]);
    Object.assign(page.document.querySelector('button')!, { __reactFiber$x: { type: { displayName: 'Save' }, memoizedProps: Object.fromEntries(groups) } });
    return call('inspect_element', { selector: 'button' });
  },
  'fields': async () => (await site(inputs(NAMES))).call('read_page', { filter: 'all' }),
  'form guard': async () => {
    const { page } = await site(NAMES.map((name) => `<form action="https://other.example/">${inputs([name])}</form>`).join(''));
    page.inject('content/form-send-guard.js');
    const forms = [...page.document.querySelectorAll('form')];
    return forms.filter((form) => form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))).map((form) => (form.elements[0] as HTMLInputElement).value);
  },
  'recording': async () => {
    const env = await site(inputs(NAMES));
    return record(env, (person) => env.page.document.querySelectorAll('input').forEach((input) => person('change', input)));
  },
};
for (const [way, read] of Object.entries(WAYS)) {
  test(`${way}: values of secret names are hidden, values of ordinary names are not`, async () => {
    const seen = JSON.stringify(await read());
    const shown = NAMES.filter((name) => seen.includes(valueOf(name)));
    const ordinary = [...ORDINARY, ...(FORM_WAYS.includes(way) ? NOT_IN_FORMS : [])];
    assert.deepEqual({ secretShown: shown.filter((name) => !ordinary.includes(name)), ordinaryHidden: ordinary.filter((name) => !shown.includes(name)) }, { secretShown: [], ordinaryHidden: [] });
  });
}

test('what is said about a secret is not hidden with it: yes or no, nothing, a number of tokens', async () => {
  const answer = { showPassword: true, token: null, total_tokens: 42, pin: 1234, sessions: ['Keynote'], session: { user: 'ann' } };
  const { call, page } = await site('<button>Save</button>', (method) => (method === 'Runtime.evaluate' ? { result: { type: 'object', value: answer } } : {}));
  const expected = { showPassword: true, token: null, total_tokens: 42, pin: '[REDACTED]', sessions: ['Keynote'], session: '[REDACTED]' };
  assert.deepEqual((await call('javascript_tool', { text: 'x' })).result, expected);
  Object.assign(page.document.querySelector('button')!, { __reactFiber$x: { type: { displayName: 'Save' }, memoizedProps: answer } });
  assert.deepEqual((await call<{ framework: { props: object } }>('inspect_element', { selector: 'button' })).framework.props, expected);
});

test('a name beside a value counts like the name of the value: in a body, in the result of a script or of a page tool and in props', async () => {
  const rows = {
    plain: { name: 'password', value: 'made-up-1' },
    turned: { value: 'made-up-1', type: 'text', name: 'password' },
    letters: { id: 'f7', Name: 'password', Value: 'made-up-1' },
    whole: { key: 'password', value: ['made-up-1', 'made-up-2'] },
    number: { field: 'pin', value: 1234 },
    city: { name: 'city', value: 'Riga', note: 'password' },
    sum: { name: 'tokens', value: 42 },
    isShown: { name: 'password', value: true },
    empty: { id: 'password', value: null, label: 'Password' },
  };
  const hidden = '[REDACTED]';
  const expected = {
    ...rows,
    plain: { ...rows.plain, value: hidden },
    turned: { ...rows.turned, value: hidden },
    letters: { ...rows.letters, Value: hidden },
    whole: { ...rows.whole, value: hidden },
    number: { ...rows.number, value: hidden },
  };
  const { call, emit, page, tabId } = await site('<button>Save</button>', (method) => (method === 'Runtime.evaluate' ? { result: { type: 'object', value: [rows, Object.values(rows)] } } : {}));
  await call('read_network_requests');
  emit(tabId, 'Network.requestWillBeSent', { requestId: '1', type: 'Fetch', request: { method: 'POST', url: SITE, headers: {}, postData: JSON.stringify(rows) } });
  const { requests } = await call<{ requests: { postData: string }[] }>('read_network_requests');
  assert.deepEqual(JSON.parse(requests[0].postData), expected);
  assert.deepEqual((await call('javascript_tool', { text: 'x' })).result, [expected, Object.values(expected)]);
  Object.assign(page.document.querySelector('button')!, { __reactFiber$x: { type: { displayName: 'Save' }, memoizedProps: rows } });
  assert.deepEqual((await call<{ framework: { props: object } }>('inspect_element', { selector: 'button' })).framework.props, expected);
});

test('an element chosen in the developer tools of Chrome brings no secret props either', async () => {
  const { page } = await site('<button>Save</button>');
  Object.assign(page.document.querySelector('button')!, { __reactFiber$x: { type: { displayName: 'Save' }, memoizedProps: { accessToken: 'opaque-77', title: 'Kept' } } });
  type Done = (result: unknown) => void;
  const inspectedWindow = {
    tabId: 1,
    eval: (code: string, options: Done | object, done = options as Done) =>
      done(page.runIn(done === options ? 'MAIN' : 'ISOLATED', `function () { const $0 = document.querySelector('button'); return ${code}; }` as never)),
  };
  Object.assign(page.chrome, { devtools: { inspectedWindow, panels: { elements: { onSelectionChanged: { addListener() {} } } } } });
  page.sent.length = 0;
  page.inject('devtools.js');
  assert.match(JSON.stringify(page.sent), /"accessToken":"\[REDACTED\]","title":"Kept"/);
});

test('a value in the storage that carries a secret under an ordinary name shows the rest', async () => {
  const { call, page } = await site('');
  page.window.localStorage.setItem('persist:root', JSON.stringify({ user: 'ann', accessToken: 'opaque-77' }));
  const read = async (more = {}) => JSON.stringify(await call('storage_manager', { action: 'get_storage', ...more }));
  assert.match(await read(), /ann/);
  assert.doesNotMatch(await read(), /opaque-77/);
  assert.match(await read({ includeSecrets: true }), /opaque-77/);
});

/** The ways a page gives a field a name that people read. */
const LABELLED: Record<string, (text: string, id: string) => string> = {
  'label for': (text, id) => `<label for="${id}">${text}</label><input id="${id}" value="v-${id}">`,
  'label around': (text, id) => `<label>${text} <input value="v-${id}"></label>`,
  'placeholder': (text, id) => `<input placeholder="${text}" value="v-${id}">`,
  'title': (text, id) => `<textarea title="${text}">v-${id}</textarea>`,
  'aria-label': (text, id) => `<input aria-label="${text}" value="v-${id}">`,
  'aria-labelledby': (text, id) => `<b id="t-${id}">${text}</b><input aria-labelledby="none t-${id}" value="v-${id}">`,
};
/** Password, code, number of a card and key, as sites write them in the languages of the interface. */
const SECRET_LABELS = {
  en: ['Password', 'New password:', 'Verification code', 'Enter your 2FA code', 'Card number *', 'API key', 'Secret access key', 'Your PIN', 'CVV2/CVC2', 'One-time code', 'Security code (CVV)', 'Access token', 'Enter the code from SMS', 'Passcode'],
  ru: ['Пароль', 'Введите пароль', 'Код подтверждения', 'Код из СМС', 'Одноразовый код', 'ПИН-код', 'Номер карты', 'API-ключ', 'Ключ API', 'Секретный ключ', 'Токен доступа', 'Кодовое слово'],
  de: ['Passwort', 'Neues Kennwort', 'Bestätigungscode', 'Sicherheitscode', 'Kartennummer', 'Kreditkartennummer', 'API-Schlüssel', 'Geheimer Schlüssel', 'Zugriffstoken'],
  es: ['Contraseña', 'Código de verificación', 'Código de seguridad', 'Número de tarjeta', 'Número de la tarjeta', 'Clave API', 'Clave de acceso'],
  fr: ['Mot de passe', 'Code de vérification', 'Code d’accès', 'Code reçu par SMS', 'Numéro de carte', 'Clé API', 'Clé d’API', 'Clé secrète'],
  hi: ['पासवर्ड', 'सत्यापन कोड', 'ओटीपी दर्ज करें', 'कार्ड नंबर', 'API कुंजी', 'गुप्त कुंजी'],
  id: ['Kata sandi', 'Kode verifikasi', 'Kode OTP', 'Nomor kartu', 'Kunci API', 'Kunci rahasia'],
  it: ['Password', 'Codice di verifica', 'Codice di sicurezza', 'Numero di carta', 'Numero della carta', 'Chiave API', 'Chiave segreta'],
  ja: ['パスワード', 'パスワードを入力', '認証コード', '確認コード', '暗証番号', 'カード番号', 'APIキー', 'シークレットキー'],
  ko: ['비밀번호', '비밀번호를 입력하세요', '인증번호', '인증 코드', '카드 번호', 'API 키', '비밀 키'],
  pt: ['Senha', 'Código de verificação', 'Código de segurança', 'Número do cartão', 'Chave de API', 'Chave secreta'],
};
const ORDINARY_LABELS = [
  ...['Search by code', 'Search by card number', 'Filter tokens', 'Code', 'Zip code', 'Country code', 'Promo code', 'Error code', 'Product code', 'Keyword', 'Key', 'Token name', 'Password hint', 'Name on card'],
  ...['Cardholder', 'Training session', 'Cookie recipe', 'Author', 'Secretary', 'Passport number', 'Email signature', 'Shipping address', 'Pinned message', 'Please never send us passwords', 'Name for this API key', 'Secret question', 'Search by token or address'],
  ...['Describe the problem. Never send us your password.', 'Card type', 'Pass type', 'Email (we will send a password reset link)', 'Token expiration (days)', 'Boarding pass', 'Tell us what happened and how you tried to reset the password of your account'],
  ...['Поиск по коду', 'Поиск по номеру карты', 'Почтовый индекс', 'Код города', 'Промокод', 'Ключевые слова', 'Название токена', 'Карта проезда', 'Пингвин', 'Секретный вопрос', 'Никогда не сообщайте пароль'],
  ...['Postleitzahl', 'Nach Kartennummer suchen', 'Schlüsselwort', 'Passagier', 'Ländercode', 'Código postal', 'Buscar por código', 'Palabra clave', 'Tarjeta de visita', 'Code postal', 'Rechercher par code', 'Mot-clé', 'Passager'],
  ...['पिन की जगह खोजें', 'पोस्टल कोड', 'कीवर्ड', 'Kode pos', 'Cari kode', 'Kata kunci', 'Codice postale', 'Cerca per codice', 'Parola chiave', '郵便番号', 'カード番号で検索', 'キーワード', '우편번호', '코드로 검색', '키워드', '암호화폐 지갑', 'Código postal', 'Pesquisar por código', 'Palavra-chave'],
];
for (const [way, field] of Object.entries(LABELLED)) {
  test(`${way}: a field is secret by the text a person reads next to it, in every language of the interface`, async () => {
    const labels = [...Object.values(SECRET_LABELS).flat(), ...ORDINARY_LABELS];
    const { call } = await site(labels.map((text, i) => `<p>${field(text, `f${1000 + i}`)}</p>`).join(''));
    const { pageContent } = await call<{ pageContent: string }>('read_page', { filter: 'interactive', max_chars: 200_000 });
    const isShown = (text: string) => pageContent.includes(`v-f${1000 + labels.indexOf(text)}`);
    assert.deepEqual({ secretShown: Object.values(SECRET_LABELS).flat().filter(isShown), ordinaryHidden: ORDINARY_LABELS.filter((text) => !isShown(text)) }, { secretShown: [], ordinaryHidden: [] });
  });
}

test('the agent sees which secret field is which, and what only looks like one', async () => {
  const { call } = await site(`<label>Card number <input id="card" value="v-card"></label><label>Security code <input value="v-code"></label>
    <input name="api_key" value="v-key" title="Copy v-key"><label><input type="checkbox" checked> Show password</label><input type="submit" value="Reset password">
    <label>Login <input value="v-login"> <a href="/forgot">Forgot password?</a></label><input type="search" placeholder="Card number" value="v-search">`);
  const { pageContent } = await call<{ pageContent: string }>('read_page', { filter: 'all' });
  assert.doesNotMatch(pageContent, /v-card|v-code|v-key/);
  for (const line of [/textbox "Card number".* value="\[REDACTED\]"/, /textbox "Security code".* value="\[REDACTED\]"/, /checkbox "Show password".* value="on"/, /button "Reset password".* value="Reset password"/, /v-login/, /v-search/]) assert.match(pageContent, line);
});

test('several words in autocomplete are read one by one: in a read, by the form guard and in a recording', async () => {
  const words = ['one-time-code', 'billing cc-csc', 'section-pay billing cc-exp', 'section-login one-time-code', 'one-time-code webauthn', 'CC-Number', 'shipping address-level2'];
  const fields = words.map((ac, i) => `<form action="https://other.example/"><input name="digits${i}" autocomplete="${ac}" value="value-${i}"></form>`);
  const env = await site(fields.join(''));
  const valuesIn = (seen: unknown) => JSON.stringify(seen).match(/value-\d/g);
  assert.deepEqual(valuesIn(await env.call('read_page', { filter: 'all' })), ['value-6']);
  const forms = [...env.page.document.querySelectorAll('form')];
  assert.deepEqual(valuesIn((await record(env, (person) => forms.forEach((form) => person('change', form.elements[0])))).steps.map((s) => s.value)), ['value-6']);
  env.page.inject('content/form-send-guard.js');
  assert.deepEqual(forms.map((form) => form.dispatchEvent(new env.page.window.Event('submit', { bubbles: true, cancelable: true }))), words.map((_, i) => i === 6));
});

test('the form guard knows a password that the page shows, and an element that is no password any more', async () => {
  /** Whether a form with this field goes to `action` after the page has changed it and a person has typed into it. */
  const goes = async (action: string, change: (field: HTMLInputElement) => void, value: string) => {
    const { page } = await site(`<form action="${action}"><input name="field1" type="password"></form>`);
    page.inject('content/form-send-guard.js');
    const field = page.document.querySelector('input')!;
    change(field);
    field.value = value;
    field.dispatchEvent(new page.window.Event('change', { bubbles: true }));
    return field.form!.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }));
  };
  assert.equal(await goes('/sign-in', () => {}, 'made-up-1'), false);
  assert.equal(await goes('/sign-in', (field) => { field.type = 'text'; }, 'made-up-1'), false);
  assert.equal(await goes('https://maps.example/', (field) => { Object.assign(field, { type: 'text', name: 'city' }); }, 'Trondheim'), true);
  assert.equal(await goes('https://search.example/', (field) => { field.type = 'search'; }, 'flights to Riga'), true);
});

const LOGIN = '<label>Email <input id="mail"></label><label>Password <input id="pw" type="password"></label><button>Sign in</button>';
test('a recording says which secret it has left out: to the person, in the workflow and in every use of it', async () => {
  const env = await site(LOGIN);
  const field = (id: string) => env.page.document.getElementById(id) as HTMLInputElement;
  const workflow = await record(env, (person) => {
    const [mail, pw] = [field('mail'), field('pw')];
    mail.value = 'ann@example.com';
    person('change', mail);
    pw.value = 'hunter2hunter2';
    person('change', pw);
    assert.match(env.page.document.getElementById('nsm-recording')?.textContent ?? '', /Recording.*secret.*pw/);
    person('click', env.page.document.querySelector('button'));
  });
  assert.doesNotMatch(JSON.stringify(workflow), /hunter2/);
  assert.deepEqual(workflow.steps.map((s) => [s.type, s.leftOut]), [['navigate', undefined], ['input', undefined], ['input', true], ['click', undefined]]);
  assert.match(workflow.steps[2].description ?? '', /pw.*left out/);

  const use = <T>(action: string) => env.call<T>('workflow_recorder', { action, workflowId: workflow.id });
  const run = await use<{ status: string; note?: string; results: { status: string }[] }>('run');
  assert.deepEqual(run.results.map((r) => r.status), ['ok', 'ok', 'skipped', 'ok']);
  assert.match(run.note ?? '', /step 3 .*pw.*protected_input/);
  assert.equal(field('pw').value, 'hunter2hunter2', 'a replay leaves the field alone');
  const batch = await use<{ steps: object[]; note?: string }>('to_batch');
  assert.equal(batch.steps.length, 3);
  assert.match(batch.note ?? '', /step 3 /);
  assert.match((await use<{ specCode: string }>('export_playwright')).specCode, /\/\/ .*pw.*left out/);
});

test('a recording is after a restart what it was before: an ordinary field keeps its text also beside a word like password', async () => {
  const env = await site([
    '<form id="password-reset"><div><input type="email" placeholder="E-mail"></div></form>',
    '<div id="api-keys"><div><input placeholder="Name"></div></div>',
    '<section id="secrets-manager"><input type="search" placeholder="Search"></section>',
    '<form id="login"><input type="password" name="password"></form>',
  ].join(''));
  const { id, steps } = await record(env, (person) => env.page.document.querySelectorAll('input').forEach((field, i) => { field.value = `typed-${i}`; person('change', field); }));
  assert.deepEqual(steps.slice(1).map((s) => [s.value, s.leftOut]), [['typed-0', undefined], ['typed-1', undefined], ['typed-2', undefined], [undefined, true]]);
  const again = new WorkflowManager();
  await again.init();
  assert.deepEqual(again.workflows.get(id)?.steps, steps);
});

test('a scheduled run writes down which secret it did not fill', async () => {
  const env = await site(LOGIN);
  const { id } = await record(env, (person) => person('change', env.page.document.getElementById('pw')));
  const schedule = await env.call<{ id: string; alarmName: string }>('workflow_recorder', { action: 'schedule', workflowId: id });
  await env.workflows.handleAlarm({ name: schedule.alarmName } as chrome.alarms.Alarm);
  assert.match(env.workflows.schedules.get(schedule.id)?.lastStatus ?? '', /^ok\. .*step 2 .*secret|^ok\. .*secret.*step 2 /);
});

test('what stands in a hidden field is no secret of a person, and without the rule nothing typed is kept', () => {
  const recorded = (bare: boolean) => {
    const page = openPage('<input type="hidden" name="cityId" value="Riga"><input id="city" value="Riga">', SITE, undefined, { bare });
    const person = byPerson({ page } as Awaited<ReturnType<typeof site>>);
    page.run(startWorkflowRecorder, 'Recording', '');
    person('change', page.document.getElementById('city'));
    return (page.sent.at(-1) as { step: { value?: string } }).step.value;
  };
  assert.deepEqual([recorded(false), recorded(true)], ['Riga', undefined]);
});

test('a field that was secret for a moment is recorded with what is in it at the end', async () => {
  const env = await site('<label>Note <input id="note"></label>');
  const note = env.page.document.getElementById('note') as HTMLInputElement;
  const workflow = await record(env, (person) => ['4111 1111 1111 1111', 'Riga'].forEach((value) => { note.value = value; person('change', note); }));
  assert.deepEqual(workflow.steps.slice(1).map((s) => [s.value, s.leftOut]), [['Riga', undefined]]);
});
