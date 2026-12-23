// The one rule for what is a secret: names in code, fields and texts of a page. Bundled into the content scripts and the worker.
import { labelsIn, textWithout } from './labels.ts';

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
/** The page says that the field is for a mail, a name or an address: "PIN code" is a postal code in India. */
const ORDINARY_AUTOCOMPLETE_RE = /^(?:email|tel|username|nickname|name|(?:given|additional|family|cc|country)-name|organization|street-address|address-(?:line|level)|postal-code|country|bday|url)/;

/** Accents stand in order after NFKD, and that takes the square of their number: like Unicode itself advises, 30 of them count. */
const inParts = (text: string) => text.replace(/([\p{M}\uff9e\uff9f]{30})[\p{M}\uff9e\uff9f]+/gu, '$1').normalize('NFKD');

/**
 * Every name and label is compared as words in small letters without accents, digits and signs, with a space around each:
 * accessToken2, access-token and "Access token *" are all " access token ". A pattern that does not begin with a space also
 * fits the end of a longer word: csrfmiddlewaretoken, Kreditkartennummer.
 */
function wordsOf(text: string): string {
  const plain = inParts(text).replace(/[\u0300-\u036f]/g, '').normalize('NFKC');
  const parted = plain.replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2');
  const named = parted.toLowerCase().replace(/(?<!\d)2 ?fa(?![a-z\d])/g, ' two factor ');
  return ` ${named.replace(/[^\p{L}\p{M}]+/gu, ' ').trim()} `;
}
const oneOf = (...patterns: string[]) => new RegExp(patterns.join('|'));

/** A secret in a name in code and in a text for people. The languages are those of the interface. */
const SECRET_RE = oneOf(
  '(?:password|passwd|pwd|passcode|passphrase|passkey|token|secret|jwt)s? | (?:pswd|passw|creds) ',
  ' (?:bearer|cvv|cvc|cvn|csc|ssn|t?otp|hmac) | card verification (?:value|number) | pin (?!(?:id|color|colour|location|icon|board|map|position|mode|title|an?|this|the) )',
  ' social sec(?:urity)? |^ pass $| pass (?:word|phrase|code)s? | (?:seed|recovery) ?(?:phrase|words?) | mnemonic | security answer | connection ?string | code verifier | two factor $',
  '(?:api|access|private|secret|auth|client|encryption|decryption|signing|session|master|shared|subscription|consumer|app|application|account|license|recovery|functions|webhook|security) ?keys? ',
  '(?:security|verification|verify|confirmation|auth|authentication|authorization|access|login|sms|otp|mfa|two factor|one ?time|backup|recovery|unlock|activation|pairing|secret|card) ?codes? | code (?:from|by|in|via) (?:the |an? |your )?(?:sms|text|e ?mail|message|app|authenticator) ',
  ' (?:credit|debit) ?cards? |(?: |credit|debit|bank|gift)card ?(?:num|number|no|nr) | cc ?(?:num|number|no) ',
  // ru
  ' парол| parol | токен| секрет[аы]? | пин ?(?:кода?)? | кодов[а-я]* слов| код[а-я]* (?:подтверждения|безопасности|доступа|проверки|авторизации|активации|восстановления|(?:для )?входа|из (?:sms|смс|письма|почты|e ?mail|приложения)) ',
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
  'पासवर्ड|पासकोड|ओटीपी|टोकन| पिन (?!कोड )|(?:सत्यापन|सुरक्षा|पुष्टि|एक्सेस|प्रमाणीकरण) कोड|कार्ड (?:नंबर|नम्बर|संख्या)|(?:api|एपीआई|एक्सेस|गुप्त|निजी|सुरक्षा) कुंजी',
  // ja
  'パスワード|パスコード|パスフレーズ|暗証番号|認証番号|トークン|シークレット|クレジットカード|カード ?番号|(?:認証|確認|検証|セキュリティ|アクセス|ワンタイム|バックアップ) ?コード|(?:api|アクセス|秘密|プライベート) ?(?:キー(?!ワード)|鍵)',
  // ko
  '비밀 ?번호|패스워드|암호(?!화)|토큰|시크릿|신용 ?카드|카드 ?번호|인증 ?(?:번호|코드)|(?:확인|보안) ?코드|(?:api|액세스|비밀|보안|개인) ?키(?!워드)'
);
/** What people are asked for in words that are no names in code. */
const SECRET_LABEL_RE = oneOf(
  ' (?:memorable|secret) word | digit (?:code|pin) | e ?mail code | code to (?:log in|sign in|verify|confirm) | code (?:(?:that )?(?:we|you) (?:have |ve |just )?|was )?(?:sent|received|got|texted|emailed) | answer to (?:your |the )?(?:security|secret) question ',
  // ru
  ' секретн[а-я]* (?:слов|фраз)| (?:сид|seed|кодов[а-я]*|мнемонич[а-я]*) фраз| фраз[а-я]* (?:для )?восстановления | ответ[а-я]* на (?:секретн|контрольн)[а-я]* вопрос',
  ' код[а-я]* (?:из (?:\\S+ )?цифр|с (?:обратнои|оборотнои) сторон|отправленн|которыи (?:мы |вам ))| \\S*значн[а-я]* код(?! (?:страны|региона|города) )',
  // de; a "tan" is an adverb in Spanish and a colour in English
  'geheim(?:zahl|wort|code) |^ (?:(?:ihre|deine|die|bitte|sms|push|photo|chip|i|m) ?)*tan (?:eingeben |nummer )?$|prufziffer | stelliger? code | code den wir | code (?:aus|per) (?:der |dem |ihrer |ihrem )?(?:sms|e ?mail|app|nachricht) |antwort auf (?:die |ihre |deine )?(?:sicherheits|geheim)frage |wiederherstellungs ?phrase ',
  // es, pt, it, fr: "clave" is also any other key, so it has to stand alone
  '^ clave $| palavras? passe | code confidentiel | codice di controllo | (?:palabra|palavra|parola|mot) (?:secret|segret)| fras[ea] (?:(?:de |di )?recuper|semilla|semente|segret|secret)| phrase (?:de recuperation|secrete|mnemo)',
  ' (?:codigo|codice|code) (?:de |a |di )?(?:\\S+ )?(?:digitos|cifre|chiffres) | (?:codigo|codice|code) (?:(?:que|che) (?:\\S+ ){0,3}(?:envi|invi|envoy)|enviado |inviato |envoye |recibido |recebido |ricevuto |recu )',
  ' (?:respuesta|resposta|risposta|reponse) (?:(?:a|a la|alla|a sua|a tu|a votre) (?:pregunta|pergunta|domanda|question) (?:de |di )?(?:secret|segret|segur|sicur|securite)|secret|segret)',
  // id
  ' kode (?:\\S+ )?digit | kode yang (?:kami |di ?)?kirim| frasa (?:pemulihan|rahasia|benih) | kata rahasia | jawaban (?:rahasia|pertanyaan (?:keamanan|rahasia)) ',
  // hi
  'सीवीवी|सीवीसी|गुप्त (?:कोड|शब्द|उत्तर)|अंकों (?:का|वाला) कोड|भेजा गया कोड|कार्ड सत्यापन|(?:रिकवरी|सीड) (?:वाक्यांश|फ\u093c?्रेज\u093c?)|(?:सुरक्षा|गुप्त) प्रश्न का (?:उत्तर|जवाब)',
  // ja
  '合言葉|セキュリティ ?番号|秘密の質問の(?:答|回答)|桁の ?コード|(?:送信された|届いた) ?コード|(?:リカバリー?|シード|復元) ?フレーズ',
  // ko
  '자리 ?코드|(?:전송된|받은) ?코드|(?:복구|시드) ?(?:구문|문구)|니모닉|(?:보안|비밀) ?질문의? ?(?:답변|정답|답)'
);
/** Names in code only: for people a session is a meeting and a pass opens a door. */
const SECRET_IN_CODE_RE = oneOf(
  ' pw $',
  ' (?:pass(?: (?:confirm|confirmation|again|repeat|new|old))?|o?auth|authorization|cookies?|session|csrf|xsrf|sid|sig) $',
  ' s?sess | session data | auth (?:data|tkt|ticket) | (?:x (?:\\S+ ){0,3}|oauth |stripe |webhook |svix )signature $',
  // Known sessions of web servers and big sites: PHPSESSID, ASPSESSIONIDABCD, .ASPXAUTH, the family of SID at Google.
  'sess(?:ion)? ?ids? | (?:asp|j)sessionid| shibsession |aspxauth | oauth proxy | firebase auth | user session same site | sid (?:guard|tt|ucp) ',
  '^ (?:secure |host )?p?(?:s?api|[hlos])?sid(?:cc|ts)? $'
);
/** Named like a secret, and something else: the limit of a language model, the card of a library, the code of a booking. */
const ORDINARY_RE = oneOf(
  ' (?:max|maximum|min|minimum|total|prompt|completion|input|output|cached|reasoning|context|design|theme|colou?r) (?:\\S+ ){0,2}tokens | tokens (?:per|used) | tokens? ids? $',
  ' (?:loyalty|member|membership|library|bonus|club|rewards?|discount|id|identity|student) card (?:num|number|no|nr) | (?:booking|reservation|order|flight) confirmation (?:code|number) '
);
/** What is said about a secret is not one: token_type, passwordRequired. */
const ABOUT_IN_CODE_RE =
  / (?:type|count|limit|usage|length|size|url|uri|endpoint|expir\S*|at|in|on|ttl|age|required|enabled|disabled|policy|rules?|strength|status|errors?|name|label|placeholder|hint|questions?|holder|days|hours|minutes|seconds|address|amount|balance|price|symbol|decimals|contract|standard|ref|details) $/;
/** The names in code of what stands next to a secret in a form: forgot-password-email. */
const BESIDE_SECRET_RE = / (?:e ?mail|phone|user ?name) $/;
/** The same for people: "Password hint", "Length of the password". The words are fewer, because a label is a sentence: "Enter the password to sign in". */
const ABOUT_LABEL_RE = oneOf(
  '^(?!.* (?:answer|for|to) ).* (?:type|count|limit|usage|length|size|url|uri|endpoint|policy|rules?|strength|status|errors?|name|label|hint|holder|amount|balance|price|budget|symbol|decimals|contract|standard|manager|questions?) $',
  ' (?:token|contract) address $| (?:expiration|expiry|expires after|lifetime|ttl|age|duration|validity)(?: (?:period|time|date))?(?: (?:days|hours|minutes|seconds))? $| (?:number|amount|length|type) of (?:\\S+ )?(?:tokens?|passwords?|codes|keys) |^ pin code $| (?:postal|area|city|delivery) pin code ',
  // ru
  ' (?:длин[ауы]|срок[а-я]*|подсказк[а-я]*|количеств[а-я]*|лимит[а-я]*|максим[а-я]*|макс|типа?|сложность|надежность|требования|политика) (?:\\S+ ){0,2}(?:парол|токен|ключ|код|пин)| (?:число|адрес|баланс|цена|стандарт) токен',
  ' подтверждения (?:брон|заказ)| номер[а-я]* карты (?:лояльности|постоянного)',
  // de
  ' (?:maximal\\S*|max|anzahl|lange|dauer|gultigkeit\\S*) (?:\\S+ ){0,2}(?:token|passw|kennw|schlussel)|(?: |passwort|kennwort|token)(?:lange|hinweis|dauer|typ|anzahl|richtlinien?|gultigkeit|ablauf|adresse|starke) $',
  '(?:buchungs|reservierungs|bestell)\\S*code |(?:kunden|bonus|treue|mitglieds|bibliotheks) ?kartennummer ',
  // es, pt, it, fr
  '^ (?:\\S+ )?(?:longitud|duracion|validez|caducidad|pista|politica|cantidad|maximo|fortaleza|direccion|saldo|precio|comprimento|tamanho|duracao|validade|dica|quantidade|forca|endereco|preco|lunghezza|durata|validita|scadenza|suggerimento|quantita|robustezza|indirizzo|prezzo|longueur|taille|duree|validite|indice|regles?|force|adresse|solde|prix|tipo|type) (?:\\S+ )?(?:de|del|du|des|d|da|do|dos|das|di|della|dei|per|para|pour) ',
  ' (?:numero|nombre) (?:\\S+ )?(?:de|di) tokens? | (?:confirmacion|confirmacao|confirmation|conferma) (?:(?:de|da|do|della|di|du|la|dell) )*(?:reserva|pedido|commande|prenotazione|ordine)',
  ' (?:numero|num) (?:(?:de|da|do|della|di|la) )*(?:tarjeta|cartao|carta|carte) (?:(?:de|di|da|d) )?(?:f[ie]d|lealtad|socio|membr|identi|puntos|pontos|punti|biblio)',
  // id
  ' (?:panjang|masa berlaku|petunjuk|kebijakan|jumlah|jenis|tipe|kekuatan|batas|maksimum|maksimal|maks) (?:\\S+ )?(?:kata sandi|sandi|token|kode|kunci|kartu) | (?:alamat|saldo|harga) token | konfirmasi (?:pemesanan|pesanan|reservasi|booking) | nomor kartu (?:anggota|member|identitas) ',
  // hi
  '(?:लंबाई|लम्बाई|संकेत|सीमा|अवधि|प्रकार|नाम|मजबूती) $|टोकन (?:की )?संख्या|अधिकतम टोकन|टोकन पता|(?:बुकिंग|ऑर्डर|आरक्षण) (?:की )?पुष्टि|(?:सदस्यता|लॉयल्टी|पहचान) कार्ड (?:नंबर|संख्या)',
  // ja
  '(?:長さ|文字数|ヒント|期限|上限|トークン数|種類|タイプ|名|トークンアドレス|強度|ポリシー) $|(?:予約|注文)の?確認|(?:会員|ポイント|メンバーズ) ?カード ?番号',
  // ko
  '(?:길이|힌트|기간|만료일?|개수|토큰 ?수|유형|종류|이름|토큰 ?주소|한도|강도|정책) $|(?:예약|주문) ?확인|(?:멤버십|회원|포인트) ?카드 ?번호'
);
/** The field asks for a mail address, a phone or a login, and says what it is good for: "Email to reset your password". */
const CONTACT_LABEL_RE = oneOf(
  '^ (?:please )?(?:(?:enter|type|provide) )?(?:your |the )?(?:user ?name|(?:(?:mobile |tele)?phone|mobile)(?: number)?|e ?mail)(?: address)?(?: or \\S+)? (?:for|to|where|we|so|used|linked) | (?:reset|recovery) (?:e ?mail|phone)(?: address| number)? $',
  '^ (?:(?:введите|укажите) )?(?:ваш[а-я]* |свои )?(?:(?:адрес|номер)[а-я]* )?(?:электронн[а-я]* )?(?:e ?mail|почт[ауы]|телефона?|логин) (?:для|чтобы|на котор|к котор|куда)',
  '^ (?:(?:bitte )?(?:geben sie )?(?:ihre|deine|die) )?(?:e ?mail(?: ?adresse)?|telefonnummer|handynummer|benutzername) (?:zum|zur|um|fur|an die) ',
  '^ (?:\\S+ )?(?:tu |su |el |seu |o |la tua |la |il tuo |votre |l )?(?:direccion de |numero de |numero di |endereco de |indirizzo |adresse )?(?:e ?mail|correo(?: electronico)?|courriel|telefono|telefone|telephone|celular) (?:para|per|pour|al que|em que|a cui) ',
  '^ (?:masukkan )?(?:alamat |nomor )?(?:e ?mail|telepon|ponsel|hp) (?:anda )?(?:untuk|guna|yang) ',
  '(?:ईमेल|मोबाइल नंबर|फ\u093c?ोन नंबर)(?: पता)?(?: दर्ज करें| डालें)? $|(?:メールアドレス|電話番号)(?:を ?(?:入力|記入)\\S*)? $|(?:이메일|전화 ?번호)(?: ?주소)?을?를?(?: 입력\\S*)?(?: \\S*세요)? $'
);
/** A search, a warning, or the name of a secret: the field itself holds something else. */
const OTHER_LABEL_RE = oneOf(
  '^ (?:search|find|filter|look ?up|поиск|искать|наити|фильтр|suche|suchen|finden|filtern?|buscar?|busqueda|filtrar|recherche|rechercher|chercher|filtrer|cerca|cercare|ricerca|trova|filtra|pesquisar?|procurar|cari|pencarian|saring) ',
  ' (?:suchen|finden|filtern) $|खोज|検索|絞り込|검색',
  ' (?:not|never|don t|не|никогда|nicht|nie|nunca|jamais|jangan) ',
  '^ (?:how|which|why|when|do|does|did|как|сколько|почему|когда|wie (?:viele?|oft|lang)|warum|wann|como|cuant[oa]s?|cuando|comment|combien|pourquoi|quand|quant[aio]s?|perche|quando|bagaimana|mengapa|kapan) ',
  ' link $|^ (?:name (?:of|for)|имя|название|nom d|nombre de|nome d|nama) '
);
const MAX_LABEL = 60;
const CC_DIGITS_RE = /^(?:\d[ -]*?){13,19}$/;
/** Fonts that draw every character as a dot. */
const MASKING_FONT_RE = /text-security|password|dotsfont/i;

/** The name of a field, a member, a cookie, a header or a parameter says that its value is a password, a code, a token or a key. */
export function isSecretName(name: string): boolean {
  const words = wordsOf(name);
  return (SECRET_RE.test(words) || SECRET_IN_CODE_RE.test(words)) && ![ORDINARY_RE, ABOUT_IN_CODE_RE, BESIDE_SECRET_RE].some((other) => other.test(words));
}

/** What tells what a member holds: its own name, or a secret one beside it. {"name": "password", "value": "…"} says the same as {"password": "…"}. */
export function nameOfMember(name: string, members: Iterable<[name: string, value: unknown]>): string {
  if (!/^value$/i.test(name)) return name;
  for (const [key, beside] of members) {
    if (/^(?:name|key|field|id)$/i.test(key) && typeof beside === 'string' && isSecretName(beside)) return beside;
  }
  return name;
}

/** The same for one of the members of an object: yes, no, nothing and "tokens": 42 tell no secret. */
export function isSecretMember(member: string, value: unknown, members: [name: string, value: unknown][]): boolean {
  if (value == null || typeof value === 'boolean') return false;
  const name = nameOfMember(member, members);
  return !(typeof value === 'number' && name.endsWith('s')) && isSecretName(name);
}

/** A copy of data without what its members with secret names hold. */
export function hideMembers<T>(data: T): T {
  if (Array.isArray(data)) return data.map(hideMembers) as T;
  if (!data || typeof data !== 'object') return data;
  const members = Object.entries(data);
  return Object.fromEntries(members.map(([name, value]) => [name, isSecretMember(name, value, members) ? REDACTED : hideMembers(value)])) as T;
}

/** The text is drawn as dots: the page treats it as a password whatever the element is. */
export function isMaskedByStyle(el: Element): boolean {
  const style = window.getComputedStyle(el) as CSSStyleDeclaration & { webkitTextSecurity?: string };
  const { webkitTextSecurity: security, fontFamily } = style;
  return Boolean(security && security !== 'none') || MASKING_FONT_RE.test(fontFamily || '');
}

/** Nobody types into them, and their label says what they do: "Show password". */
const WITHOUT_TEXT = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'range', 'color', 'file']);

/** The texts a person reads as the name of a field. */
function labelsOf(el: Element): string[] {
  const root = el.getRootNode?.() as Document | ShadowRoot | undefined;
  const labelledBy = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => id && root?.getElementById?.(id));
  const labels = (root && labelsIn(root).get(el)) ?? [];
  // "Forgot password?" stands next to the login as well.
  const texts = [...labels, ...labelledBy].map((label) => (label ? textWithout(label, 'input, select, textarea, button, a') : ''));
  return [...texts, ...['aria-label', 'placeholder', 'title'].map((name) => el.getAttribute(name) || '')];
}

function isSecretLabel(label: string): boolean {
  const words = wordsOf(label).replace(/ (?:required|optional|obligatori[oa]|obbligatori[oa]|opcional) $/, ' ');
  if (words.length > MAX_LABEL || !(SECRET_RE.test(words) || SECRET_LABEL_RE.test(words))) return false;
  return ![ORDINARY_RE, ABOUT_LABEL_RE, CONTACT_LABEL_RE, OTHER_LABEL_RE].some((other) => other.test(words));
}

/** What a page calls a field. */
const nameOf = (el: Element): string => `${el.getAttribute('name') || ''} ${el.getAttribute('id') || ''}`.trim() || labelsOf(el).join(' ').trim();

/** A password field, also while a "show" button of the page makes a text field of it. With another name the page uses the element for another field. */
export function isPasswordField(el: Element): boolean {
  const type = el.getAttribute('type')?.toLowerCase() || 'text';
  const known = (window.__nsmPasswordFields ??= new WeakMap());
  if (type === 'password') known.set(el, nameOf(el));
  return type === 'password' || (type === 'text' && known.has(el) && known.get(el) === nameOf(el));
}

/** The page says that a field is for a secret: by its look, its type, its autocomplete, its names in code or its label. */
export function isSecretField(el: Element): boolean {
  const tag = el.tagName ? el.tagName.toLowerCase() : '';
  const type = (tag === 'input' && el.getAttribute('type')?.toLowerCase()) || '';
  if ((tag !== 'input' && tag !== 'textarea') || WITHOUT_TEXT.has(type)) return isMaskedByStyle(el);
  if (type === 'hidden' || isPasswordField(el)) return true;
  const autocomplete = (el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/);
  if (autocomplete.some((word) => SENSITIVE_AUTOCOMPLETE.has(word))) return true;
  if (!autocomplete.includes('postal-code') && ['name', 'id'].some((name) => isSecretName(el.getAttribute(name) || ''))) return true;
  const isOrdinary = type === 'search' || type === 'email' || autocomplete.some((word) => ORDINARY_AUTOCOMPLETE_RE.test(word));
  return (!isOrdinary && labelsOf(el).some(isSecretLabel)) || isMaskedByStyle(el);
}

/** The value of this element must not reach an agent: also one that looks like the number of a card, or that a person typed. */
export function isSensitiveField(el: Element): boolean {
  if (isSecretField(el)) return true;
  if (!/^(?:input|textarea)$/i.test(el.tagName || '')) return false;
  const val = ((el as HTMLInputElement).value || '').trim();
  if (val && CC_DIGITS_RE.test(val)) return true;
  // Also the plain copy of a password field that a "show" button of the page brings up.
  return Boolean(window.__nsmProtectedFields?.some((field) => field === el || (val && isSameTyped(field.value.trim(), val))));
}

/**
 * The same text in every case, for CSS and scripts change it: ß, ẞ and SS are one, so are i, I, ı and İ, wide and usual letters,
 * and one space and several. Accents are left out, because Greek capitals have none.
 */
const inOneCase = (text: string): string => inParts(text.replace(/\s+/g, ' ').toLowerCase().toUpperCase()).replace(/[\u0300-\u036f]/g, '');
/** A shorter one would take ordinary words with it: it counts only as it was typed. */
const countsInAnyCase = (typed: string) => inOneCase(typed).length > 3;
const isSameTyped = (typed: string, text: string) => typed === text || (countsInAnyCase(typed) && inOneCase(typed) === inOneCase(text));

type Place = [start: number, end: number];

function placesOf(secret: string, text: string): Place[] {
  const places: Place[] = [];
  for (let at = text.indexOf(secret); at >= 0; at = text.indexOf(secret, at + secret.length)) places.push([at, at + secret.length]);
  return places;
}

/** Where every letter of `inOneCase(text)` stands in `text`: ß gives two of them, an accent none. */
function lettersOf(text: string): Place[] {
  const letters: Place[] = [];
  for (const { 0: letter, index } of text.matchAll(/\s+|\P{M}\p{M}*|\p{M}+/gu)) {
    for (let n = inOneCase(letter).length; n > 0; n--) letters.push([index, index + letter.length]);
  }
  return letters;
}

/** What the person typed into a protected field, also the way it looks in an address. */
function protectedTexts(): string[] {
  // shortcut: a value of up to 3 characters is hidden in fields only, or it would hide half of the page.
  const values = (window.__nsmProtectedFields ?? []).map((field) => field.value.trim()).filter((value) => value.length > 3);
  // In an address É and é have codes of their own.
  const cases = values.flatMap((value) => [value, value.toLowerCase(), value.toUpperCase()]);
  const inAddress = (value: string) => [encodeURIComponent(value), encodeURI(value), new URLSearchParams([['', value]]).toString().slice(1)];
  return [...new Set(cases.flatMap((value) => [value, ...inAddress(value)]))];
}

/** The one place that compares: `text` without the `masked` texts, as they are, and without what the person typed, in any case. */
function hide(text: string, masked: string[] = []): string {
  if (text.includes(REDACTED)) return text.split(REDACTED).map((part) => hide(part, masked)).join(REDACTED);
  const typed = protectedTexts();
  let places = [...new Set([...masked, ...typed])].flatMap((secret) => placesOf(secret, text));
  const inText = typed.length ? inOneCase(text) : '';
  const found = [...new Set(typed.filter(countsInAnyCase).map(inOneCase))].flatMap((secret) => placesOf(secret, inText));
  if (found.length) {
    const letters = lettersOf(text);
    places = places.concat(found.map(([start, end]) => [letters[start][0], letters[end - 1][1]]));
  }
  let out = '';
  let done = 0;
  for (const [start, end] of places.sort(([a], [b]) => a - b)) {
    if (start >= done) out += text.slice(done, start) + REDACTED;
    done = Math.max(done, end);
  }
  return out + text.slice(done);
}

export const hideProtected = (text: string): string => hide(text);

/** Every line of text that a sensitive element inside `root` or a protected field holds. */
export function secretTexts(root: Element): string[] {
  const secrets = new Set(protectedTexts());
  for (const el of root.querySelectorAll?.<HTMLElement>('*') ?? []) {
    if (!isSensitiveField(el)) continue;
    // Rendered text and markup text break lines differently, so they are compared line by line.
    for (const line of `${el.innerText || ''}\n${el.textContent || ''}`.split('\n')) {
      // Also with single spaces, the way a text is written down.
      for (const text of [line.trim(), line.trim().replace(/\s+/g, ' ')]) if (text) secrets.add(text);
    }
  }
  return [...secrets];
}

/** `text` was read from `root`; everything in it that comes from a sensitive element is replaced. */
export function redactText(root: Element, text: string): string {
  if (!text) return text;
  if (isSensitiveField(root)) return REDACTED;
  return hide(text, secretTexts(root));
}
