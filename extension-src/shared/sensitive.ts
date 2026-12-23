// The one rule for what is a secret: names in code, fields and texts of a page. Bundled into the content scripts and the worker.

export const REDACTED = '[REDACTED]';

const SENSITIVE_AUTOCOMPLETE = new Set([
  'cc-number',
  'cc-csc',
  'cc-exp',
  'cc-exp-month',
  'cc-exp-year',
  'new-password',
  'current-password',
  'one-time-code',
]);

/**
 * Every name and label is compared as words in small letters without accents, digits and signs, with a space around each:
 * accessToken2, access-token and "Access token *" are all " access token ". A pattern that does not begin with a space also
 * fits the end of a longer word: csrfmiddlewaretoken, Kreditkartennummer.
 */
function wordsOf(text: string): string {
  const plain = text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFKC');
  const parted = plain.replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2');
  return ` ${parted.toLowerCase().replace(/[^\p{L}\p{M}]+/gu, ' ').trim()} `;
}
const oneOf = (...patterns: string[]) => new RegExp(patterns.join('|'));

/** A secret in a name in code and in a text for people. The languages are those of the interface. */
const SECRET_RE = oneOf(
  '(?:password|passwd|pwd|passcode|passphrase|token|secret|jwt)s? ',
  ' (?:bearer|cvv|cvc|csc|ssn|t?otp|hmac) | pin (?!(?:id|color|colour|location|icon|board|map|position) )',
  ' social sec(?:urity)? |^ pass $| pass (?:word|phrase|code)s? | (?:seed|recovery) phrase | security answer ',
  '(?:api|access|private|secret|auth|client|encryption|decryption|signing|session|master|shared|subscription|consumer|app|application|account|license|recovery|functions|webhook|security) ?keys? ',
  '(?:security|verification|verify|confirmation|auth|authentication|authorization|access|login|sms|otp|mfa| fa|two factor|one ?time|backup|recovery|unlock|activation|pairing|secret|pin|card) ?codes? | code (?:from|by|in|via) (?:the |an? |your )?(?:sms|text|e ?mail|message|app) ',
  ' (?:credit|debit) ?cards? |(?: |credit|debit|bank|gift)card ?(?:num|number|no|nr) | cc ?(?:num|number|no) ',
  // ru
  ' парол| токен| секрет[аы]? | пин ?(?:кода?)? | кодов[а-я]* слов| код[а-я]* (?:подтверждения|безопасности|доступа|проверки|авторизации|активации|восстановления|(?:для )?входа|из (?:sms|смс|письма|приложения)) ',
  ' (?:смс|sms) ?код| (?:одноразов|проверочн|секретн)[а-я]* код| номер[а-я]* (?:банковскои |кредитнои |вашеи )?карты | кредитн[а-я]* карт',
  ' (?:api|апи) ?ключ| (?:секретн|закрыт|приватн)[а-я]* ключ| ключ[а-я]* (?:api|апи|доступа|шифрования|активации|восстановления) ',
  // de
  '(?:pass|kenn)w(?:ort|orter) | geheimnis | kreditkarte |karten(?:pruf)?(?:nummer|ziffer) ',
  '(?:sicherheits|bestatigungs|verifizierungs|zugangs|zugriffs|einmal|pruf|aktivierungs|wiederherstellungs|anmelde)codes? ',
  '(?:api|zugriffs|zugangs|sicherheits|verschlusselungs|geheim|geheimer|privater) ?schlussel ',
  // es, pt, it, fr
  ' contrase[nñ]as? | senhas? | mots? de passe | motdepasse | cryptogramme ',
  ' (?:codigo|codice|code) (?:de |del |di |d )?(?:verifica|segur|sicur|securite|confirma|conferma|acces|acesso|auten|authent|autori|activa|ativa|attiva|recupera|secret|segreto|sms|otp|un solo uso|usage unique|monouso|a usage unique|recu par sms)',
  ' (?:numero|num) (?:de |da |do |della |di |de la )?(?:votre |tu |su )?(?:tarjeta|cartao|carta|carte) | (?:tarjeta|cartao|carta|carte) (?:de|di) credit',
  ' (?:clave|chave|chiave|cle) (?:de |da |di |d |del )?(?:api|acces|acesso|secret|segreta|privad|privata|privee|segur|sicur|securite|cifrado|criptografia|chiffrement)',
  // id
  ' sandi | kode (?:verifikasi|keamanan|konfirmasi|akses|otp|autentikasi|otentikasi|aktivasi|pemulihan|rahasia|sms) | (?:nomor|no) kartu | kartu kredit | kunci (?:api|akses|rahasia|privat|pribadi|keamanan) ',
  // hi
  'पासवर्ड|पासकोड|ओटीपी|टोकन| पिन |(?:सत्यापन|सुरक्षा|पुष्टि|एक्सेस|प्रमाणीकरण) कोड|कार्ड (?:नंबर|नम्बर|संख्या)|(?:api|एपीआई|एक्सेस|गुप्त|निजी|सुरक्षा) कुंजी',
  // ja
  'パスワード|パスコード|パスフレーズ|暗証番号|認証番号|トークン|シークレット|クレジットカード|カード ?番号|(?:認証|確認|検証|セキュリティ|アクセス|ワンタイム|バックアップ) ?コード|(?:api|アクセス|秘密|プライベート) ?(?:キー(?!ワード)|鍵)',
  // ko
  '비밀 ?번호|패스워드|암호(?!화)|토큰|시크릿|신용 ?카드|카드 ?번호|인증 ?(?:번호|코드)|(?:확인|보안) ?코드|(?:api|액세스|비밀|보안|개인) ?키(?!워드)'
);
/** Names in code only: for people a session is a meeting and a pass opens a door. */
const SECRET_IN_CODE_RE = oneOf(
  ' (?:pass(?: (?:confirm|confirmation|again|repeat|new|old))?|o?auth|authorization|cookies?|session|csrf|xsrf|sid|sig) $',
  ' s?sess | session data | auth (?:data|tkt|ticket) | (?:x (?:\\S+ ){0,3}|oauth |stripe |webhook |svix )signature $',
  // Known sessions of web servers and big sites: PHPSESSID, ASPSESSIONIDABCD, .ASPXAUTH, the family of SID at Google.
  'sess(?:ion)? ?ids? | (?:asp|j)sessionid| shibsession |aspxauth | oauth proxy | firebase auth | user session same site | sid (?:guard|tt|ucp) ',
  '^ (?:secure |host )?p?(?:s?api|[hlos])?sid(?:cc|ts)? $'
);
/** What is said about a secret is not one: token_type, passwordRequired, "Password hint", "Secret question". */
const ABOUT_SECRET_RE =
  / (?:type|count|limit|usage|length|size|url|uri|endpoint|expir\S*|at|in|ttl|age|required|enabled|disabled|policy|strength|status|errors?|name|label|placeholder|hint|questions?|holder|days|hours|minutes|seconds|address|amount|balance|price|symbol|decimals) $/;
/** The names in code of what stands next to a secret in a form: forgot-password-email. */
const BESIDE_SECRET_RE = / (?:e ?mail|phone|user ?name) $/;
/** A search, a warning, or the name of a secret: the field itself holds something else. */
const OTHER_LABEL_RE = oneOf(
  '^ (?:search|find|filter|look ?up|поиск|искать|наити|фильтр|suche|suchen|finden|filtern?|buscar?|busqueda|filtrar|recherche|rechercher|chercher|filtrer|cerca|cercare|ricerca|trova|filtra|pesquisar?|procurar|cari|pencarian|saring) ',
  ' (?:suchen|finden|filtern) $|खोज|検索|絞り込|검색',
  ' (?:not|never|don t|не|никогда|nicht|nie|nunca|jamais|jangan) ',
  ' link $|^ (?:name (?:of|for)|имя|название|nom d|nombre de|nome d|nama) '
);
const MAX_LABEL = 60;
const CC_DIGITS_RE = /^(?:\d[ -]*?){13,19}$/;
/** Fonts that draw every character as a dot. */
const MASKING_FONT_RE = /text-security|password|dotsfont/i;

/** The name of a field, a member, a cookie, a header or a parameter says that its value is a password, a code, a token or a key. */
export function isSecretName(name: string): boolean {
  const words = wordsOf(name);
  return (SECRET_RE.test(words) || SECRET_IN_CODE_RE.test(words)) && !ABOUT_SECRET_RE.test(words) && !BESIDE_SECRET_RE.test(words);
}

/** The same for a member of an object: yes, no, nothing and "tokens": 42 tell no secret. */
export const isSecretMember = (name: string, value: unknown): boolean =>
  value != null && typeof value !== 'boolean' && !(typeof value === 'number' && name.endsWith('s')) && isSecretName(name);

/** A copy of data without what its members with secret names hold. */
export function hideMembers<T>(data: T): T {
  if (Array.isArray(data)) return data.map(hideMembers) as T;
  if (!data || typeof data !== 'object') return data;
  return Object.fromEntries(Object.entries(data).map(([name, value]) => [name, isSecretMember(name, value) ? REDACTED : hideMembers(value)])) as T;
}

/** The text is drawn as dots: the page treats it as a password whatever the element is. */
export function isMaskedByStyle(el: Element): boolean {
  const style = window.getComputedStyle(el) as CSSStyleDeclaration & { webkitTextSecurity?: string };
  const { webkitTextSecurity: security, fontFamily } = style;
  return Boolean(security && security !== 'none') || MASKING_FONT_RE.test(fontFamily || '');
}

/** Nobody types into them, and their label says what they do: "Show password". */
const WITHOUT_TEXT = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'range', 'color', 'file']);

let labelsOfPage: { changes: MutationObserver; byField: Map<Element | null, Element[]> } | undefined;

/**
 * `el.labels`. For every single field Chrome goes through the whole page to find them, so here the page is gone through once
 * for all fields, and again as soon as something has changed. Nothing is kept or watched after the running script has ended.
 */
function labelElementsOf(el: Element): Iterable<Element> {
  const root = el.getRootNode?.();
  if (!root || root !== document) return (el as HTMLInputElement).labels ?? [];
  if (!labelsOfPage || labelsOfPage.changes.takeRecords().length) {
    const forget = () => {
      changes.disconnect();
      labelsOfPage = undefined;
    };
    const changes = new MutationObserver(forget);
    changes.observe(document, { subtree: true, childList: true, attributeFilter: ['for', 'id', 'type'] });
    queueMicrotask(forget);
    const byField = new Map<Element | null, Element[]>();
    for (const label of document.querySelectorAll('label')) byField.set(label.control, [...(byField.get(label.control) ?? []), label]);
    labelsOfPage = { changes, byField };
  }
  return labelsOfPage.byField.get(el) ?? [];
}

/**
 * The text of a label without that of the controls in it: "Forgot password?" stands next to the login as well.
 * Not from a clone: with every node taken out of it Chrome looks up again all the `labels` that anybody has asked for.
 */
function ownText(label: Node): string {
  const textOf = (node: Node) => {
    if (node.nodeType === Node.ELEMENT_NODE) return (node as Element).matches('input, select, textarea, button, a') ? '' : ownText(node);
    return node instanceof Text ? node.nodeValue : '';
  };
  return [...label.childNodes].map(textOf).join('');
}

/** The texts a person reads as the name of a field. */
function labelsOf(el: Element): string[] {
  const root = el.getRootNode?.() as Document | ShadowRoot | undefined;
  const labelledBy = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => id && root?.getElementById?.(id));
  const texts = [...labelElementsOf(el), ...labelledBy].map((label) => (label ? ownText(label) : ''));
  return [...texts, ...['aria-label', 'placeholder', 'title'].map((name) => el.getAttribute(name) || '')];
}

function isSecretLabel(label: string): boolean {
  const words = wordsOf(label);
  return words.length <= MAX_LABEL && SECRET_RE.test(words) && !ABOUT_SECRET_RE.test(words) && !OTHER_LABEL_RE.test(words);
}

/** The page says that a field is for a secret: by its look, its type, its autocomplete, its names in code or its label. */
export function isSecretField(el: Element): boolean {
  const tag = el.tagName ? el.tagName.toLowerCase() : '';
  const type = (tag === 'input' && el.getAttribute('type')?.toLowerCase()) || '';
  if ((tag !== 'input' && tag !== 'textarea') || WITHOUT_TEXT.has(type)) return isMaskedByStyle(el);
  // A "show" button makes a text field of it, and it is still the same password.
  if (type === 'password') (window.__nsmPasswordFields ??= new WeakSet()).add(el);
  if (type === 'hidden' || window.__nsmPasswordFields?.has(el)) return true;
  if ((el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/).some((word) => SENSITIVE_AUTOCOMPLETE.has(word))) return true;
  if (['name', 'id'].some((name) => isSecretName(el.getAttribute(name) || ''))) return true;
  return (type !== 'search' && labelsOf(el).some(isSecretLabel)) || isMaskedByStyle(el);
}

/** The value of this element must not reach an agent: also one that looks like the number of a card, or that a person typed. */
export function isSensitiveField(el: Element): boolean {
  if (isSecretField(el)) return true;
  if (!/^(?:input|textarea)$/i.test(el.tagName || '')) return false;
  const val = ((el as HTMLInputElement).value || '').trim();
  if (val && CC_DIGITS_RE.test(val)) return true;
  // Also the plain copy of a password field that a "show" button of the page brings up.
  return Boolean(window.__nsmProtectedFields?.some((field) => field === el || (val && field.value.trim() === val)));
}

/** What the person typed into a protected field, also the way it looks in an address, the longest first. */
function protectedTexts(): string[] {
  // shortcut: a value of up to 3 characters is hidden in fields only, or it would hide half of the page.
  const values = (window.__nsmProtectedFields ?? []).map((field) => field.value.trim()).filter((value) => value.length > 3);
  const inAddress = (value: string) => [encodeURIComponent(value), encodeURI(value), new URLSearchParams([['', value]]).toString().slice(1)];
  return [...new Set(values.flatMap((value) => [value, ...inAddress(value)]))].sort((a, b) => b.length - a.length);
}

export const hideProtected = (text: string): string => protectedTexts().reduce((out, secret) => out.split(secret).join(REDACTED), text);

/** Every line of text that a sensitive element inside `root` or a protected field holds, the longest first. */
export function secretTexts(root: Element): string[] {
  const secrets = new Set(protectedTexts());
  for (const el of root.querySelectorAll?.<HTMLElement>('*') ?? []) {
    if (!isSensitiveField(el)) continue;
    // Rendered text and markup text break lines differently, so they are compared line by line.
    for (const line of `${el.innerText || ''}\n${el.textContent || ''}`.split('\n')) {
      if (line.trim()) secrets.add(line.trim());
    }
  }
  return [...secrets].sort((a, b) => b.length - a.length);
}

/** `text` was read from `root`; everything in it that comes from a sensitive element is replaced. */
export function redactText(root: Element, text: string): string {
  if (!text) return text;
  if (isSensitiveField(root)) return REDACTED;
  return secretTexts(root).reduce((out, secret) => out.split(secret).join(REDACTED), text);
}
