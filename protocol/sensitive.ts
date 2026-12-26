// Pure-JS secret-name classification and object member redaction shared between extension and hub.
export const REDACTED = '[REDACTED]';

/** Accents stand in order after NFKD, and that takes the square of their number: like Unicode itself advises, 30 of them count. */
export const inParts = (text: string) => text.replace(/([\p{M}\uff9e\uff9f]{30})[\p{M}\uff9e\uff9f]+/gu, '$1').normalize('NFKD');

/** A table repeats its labels in every row, and a page is looked through many times. */
export function remembered<Result>(read: (text: string) => Result) {
  const known = new Map<string, Result>();
  return (text: string): Result => {
    if (known.has(text)) return known.get(text) as Result;
    const result = read(text);
    if (known.size >= 1000) known.clear();
    if (text.length < 300) known.set(text, result);
    return result;
  };
}

/** PINを入力, OTP번호: the Latin word is a word of its own. */
const ASIAN = '[\\u0900-\\u097f\\u3040-\\u30ff\\u4e00-\\u9fff\\uac00-\\ud7a3]';
const BESIDE_LATIN_RE = new RegExp(`(?<=[a-z])(?=${ASIAN})|(?<=${ASIAN})(?=[a-z])`, 'g');
/**
 * Every name and label is compared as words in small letters without accents, digits and signs, with a space around each:
 * accessToken2, access-token and "Access token *" are all " access token ". A pattern that does not begin with a space also
 * fits the end of a longer word: csrfmiddlewaretoken, Kreditkartennummer.
 */
export const wordsOf = remembered((text: string): string => {
  const plain = inParts(text).replace(/[\u0300-\u036f]/g, '').normalize('NFKC');
  const parted = plain.replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2');
  const named = parted.toLowerCase().replace(/(?<!\d)2 ?fa(?![a-z\d])/g, ' two factor ');
  return ` ${named.replace(BESIDE_LATIN_RE, ' ').replace(/[^\p{L}\p{M}]+/gu, ' ').trim()} `;
});

export const oneOf = (...patterns: string[]) => new RegExp(patterns.join('|'));

/** A secret in a name in code and in a text for people. The languages are those of the interface. */
export const SECRET_RE = oneOf(
  '(?:password|passwd|pwd|passcode|passphrase|passkey|token|secret|jwt)s? | (?:pswd|passw|creds) ',
  ' (?:bearer|cvv|cvc|cvn|ccv|csc|ssn|t?otp|hmac|[mt]pin) | card verification (?:value|number) | pin (?!(?:id|color|colour|location|icon|board|map|position|mode|title|an?|this|the) )',
  ' social sec(?:urity)? |^ pass $| pass (?:word|phrase|code)s? | (?:seed|recovery) ?(?:phrase|words?) | mnemonic | security answer | connection ?string | code verifier | two factor $',
  '(?:api|access|private|secret|auth|client|encryption|decryption|signing|session|master|shared|subscription|consumer|app|application|account|licen[cs]e|recovery|functions|webhook|security|activation|network|wep|wpa|wi ?fi) ?keys? ',
  '(?:security|verification|verify|confirmation|auth|authentication|authorization|access|login|sms|otp|mfa|two factor|one ?time|backup|recovery|unlock|activation|pairing|secret|card) ?codes? | code (?:from|by|in|via) (?:the |an? |your )?(?:sms|text|e ?mail|message|app|authenticator) ',
  ' (?:credit|debit) ?cards? |(?: |credit|debit|bank|gift)card ?(?:num|number|no|nr) | cc ?(?:num|number|no) | stream ?keys? ',
  // ru
  ' парол| parol | токен| секрет[аы]? | пин ?(?:кода?)? | кодов[а-я]* слов| код[а-я]* (?:подтверждения|безопасности|доступа|проверки|авторизации|активации|восстановления|(?:для )?входа|из (?:sms|смс|письма|почты|e ?mail|приложения)) ',
  ' (?:смс|sms) ?код| (?:одноразов|проверочн|секретн)[а-я]* код| номер[а-я]* (?:\\S+ )?карты | кредитн[а-я]* карт',
  ' (?:api|апи) ?ключ| (?:секретн|закрыт|приватн)[а-я]* ключ| ключ[а-я]* (?:api|апи|доступа|шифрования|активации|восстановления) ',
  // de
  '(?:pass|kenn)w(?:ort|orter) | geheimnis | kreditkarte |karten ?(?:nummer|nr) |kartenpruf(?:nummer|ziffer) ',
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
  'पासवर्ड|पासकोड|ओटीपी|टोकन| पिन (?!कोड )|(?:सत्यापन|सुरक्षा|पुष्टि|एक्सेस|प्रमाणीकरण|वेरिफ\u093c?िकेशन|सिक्योरिटी) कोड|कार्ड (?:नंबर|नम्बर|संख्या)|(?:api|एपीआई|एक्सेस|गुप्त|निजी|सुरक्षा) कुंजी',
  // ja
  'パスワード|パスコード|パスフレーズ|暗証番号|認証番号|トークン|シークレット|クレジットカード|カード ?番号|(?:認証|確認|検証|セキュリティ|アクセス|ワンタイム|バックアップ) ?コード|(?:api|アクセス|秘密|プライベート) ?(?:キー(?!ワード)|鍵)',
  // ko
  '비밀 ?번호|패스워드|패스코드|암호(?!화)|토큰|시크릿|신용 ?카드|카드 ?번호|인증 ?(?:번호|코드)|(?:확인|보안) ?코드|(?:api|액세스|비밀|보안|개인|비공개|접근|스트림) ?키(?!워드)'
);

/** Names in code only: for people a session is a meeting and a pass opens a door. */
const SECRET_IN_CODE_RE = oneOf(
  ' pw $',
  ' (?:pass(?: (?:confirm|confirmation|again|repeat|new|old))?|o?auth|authorization|csrf|xsrf) $',
  ' (?:user|login|db|admin|root|smtp)pass $| pass login $| mdp | contrasenia | parola $| haslo | psk $| (?:enc|priv|ssh) ?key $| memorable word | cryptogram $| cc cid $| tarjeta ?num(?:ero)? $| (?:github|gitlab|azure|bitbucket) pat $',
  ' (?:tfa|validation|challenge) code $| (?:client|bind|user|login|api|aws|db) credentials? $| (?:wallet|hd) seed $| secretid $| auth header $| wordpress logged in ',
  ' s?sess | session data | auth (?:data|tkt|ticket) | (?:x (?:\\S+ ){0,3}|oauth |stripe |webhook |svix )signature $',
  // Known sessions of web servers and big sites: PHPSESSID, ASPSESSIONIDABCD, .ASPXAUTH, the family of SID at Google.
  'sess(?:ion)? ?ids? | (?:asp|j)sessionid| shibsession |aspxauth | oauth proxy | firebase auth | user session same site | sid (?:guard|tt|ucp) '
);

/** Secrets in a cookie, a header or the storage, and in a form the name of a meeting or of a network. */
const SECRET_OUTSIDE_FORM_RE = oneOf(' (?:cookies?|session|sid|sig) $', '^ (?:secure |host )?p?(?:s?api|[hlos])?sid(?:cc|ts)? $');

/** Named like a secret, and something else: the limit of a language model, the card of a library, the code of a booking. */
export const ORDINARY_RE = oneOf(
  ' (?:max|maximum|min|minimum|total|prompt|completion|input|output|cached|reasoning|context|design|theme|colou?r|n|num|avg|average|stop|special|budget|remaining) (?:\\S+ ){0,2}tokens | tokens (?:per|used|remaining) | tokens? ids? $',
  ' (?:booking|reservation|order|flight) confirmation (?:code|number) '
);

/** What is said about a secret is not one: token_type, passwordRequired. */
const ABOUT_IN_CODE_RE =
  / (?:type|count|limit|usage|length|size|url|uri|endpoint|expir\S*|at|in|on|ttl|age|required|enabled|disabled|policy|rules?|strength|status|errors?|name|label|placeholder|(?<! id token )hint|questions?|holder|days|hours|minutes|seconds|address|amount|balance|price|symbol|decimals|contract|standard|ref|details|budget|supply|index|prefix|rate|ring|logo|source|visible|autocomplete|supported|attempts|history|requirements|version|arn|template|channel|algorithm|issuer|audience|scopes?|format|description|lifetime|lifespan|period|timeout|digits|method|subject|title|header name|key id|field id|last (?:used|set)|tokens? (?:list|chain id|price usd)|c[sv][cv] (?:check|result)|(?:accept|allow|enable|block) cookies) $/;

/** The names in code of what stands next to a secret in a form: forgot-password-email. */
const BESIDE_SECRET_RE = / (?:e ?mail|phone|user ?name) $/;

/** The number of a card is a secret, unless a word beside it says that nobody pays with this card: the one of a shop, a library, a phone. */
export const OTHER_CARD_RE = oneOf(
  ' (?:loyalty|member|membership|library|bonus|club|rewards?|points?|discount|store|shop|id|identity|student|employee|staff|voter|health|medical|medicare|insurance|sim|ration|residence|green|access|transport|transit|bus|metro|rail) card (?:num|number|no|nr) ',
  ' номер[а-я]* (?:бонусн|скидочн|дисконтн|накопительн|клубн|библиотечн|читательск|студенческ|медицинск|амбулаторн|страхов|транспортн|проездн|миграционн|идентификационн|id |sim |сим )[а-я]* ?карты ',
  ' номер[а-я]* карты (?:лояльности|постоянного|покупателя|участника|член|магазина|клуба|читателя|студента|сотрудника|доступа|пациента|болельщика|москвича)',
  '(?:kunden|bonus|treue|punkte|vorteils|rabatt|mitglieds|club|payback|bibliotheks|studenten|studierenden|mitarbeiter|ausweis|identitats|versicherten|versicherungs|gesundheits|krankenkassen|patienten|sim|fahr|zugangs) ?karten ?(?:nummer|nr) ',
  ' (?:numero|num|n|no|nr) (?:(?:de|da|do|della|di|la|votre|tu|su) )*(?:tarjeta|cartao|carta|carte) (?:(?:de|del|di|da|do|d|la|l) )*(?:f[ie]d|lealtad|soci|membr|miembro|adherent|abon|abbon|clube? |punt|pont|bonus|descuento|desconto|sconto|reduc|tienda|loja|negozio|magasin|biblio|identi|estudiant|estudant|etudiant|student|emplead|funcionari|employe|dipendent|sanitari|salud|saude|sante|sus |vitale|medic|segur|assicur|assurance|sim |transport|trasport|navigo|liberte|circula|grise|sejour|soggiorno|residen|acces)',
  ' (?:numero|num|n|no|nr) (?:(?:de|da|do|della|di|la) )*(?:tarjeta|cartao|carta|carte) (?:(?:de|di) )?client',
  ' (?:nomor|no) kartu (?:anggota|member|keanggotaan|loyalitas|poin|bonus|diskon|klub|toko|perpustakaan|identitas|keluarga|pelajar|mahasiswa|siswa|karyawan|pegawai|kesehatan|bpjs|asuransi|sim|akses|transportasi) ',
  '(?:सदस्यता|मेंबरशिप|लॉयल्टी|बोनस|रिवॉर्ड|डिस्काउंट|क्लब|स्टोर|लाइब्रेरी|पहचान|आधार|पैन|वोटर|राशन|छात्र|स्टूडेंट|कर्मचारी|हेल्थ|स्वास्थ्य|बीमा|सिम|मेट्रो) कार्ड (?:नंबर|नम्बर|संख्या)',
  '(?:会員|メンバーズ?|ポイント|ボーナス|割引|クラブ|ストア|ショップ|図書館?|学生|社員|職員|在留|マイナンバー|保険|診察|sim|交通|アクセス) ?カード ?番号',
  '(?:멤버십|회원|포인트|적립|보너스|할인|클럽|매장|도서관|학생|사원|직원|신분증?|보험|유심|sim|교통|출입) ?카드 ?번호'
);

/** The name of a field, a member, a cookie, a header or a parameter says that its value is a password, a code, a token or a key. */
export const isSecretName = (name: string): boolean => isSecretInCode(name, SECRET_RE, SECRET_IN_CODE_RE, SECRET_OUTSIDE_FORM_RE);
/** The same for a field of a form. */
export const isSecretFieldName = (name: string): boolean => isSecretInCode(name, SECRET_RE, SECRET_IN_CODE_RE);

function isSecretInCode(name: string, ...secrets: RegExp[]): boolean {
  const words = wordsOf(name);
  return secrets.some((secret) => secret.test(words)) && ![OTHER_CARD_RE, ORDINARY_RE, ABOUT_IN_CODE_RE, BESIDE_SECRET_RE].some((other) => other.test(words));
}

/** What tells what a member holds: its own name, or a secret one beside it. {"name": "password", "value": "…"} says the same as {"password": "…"}. */
export function nameOfMember(name: string, members: Iterable<[name: string, value: unknown]>): string {
  if (!/^value$/i.test(name)) return name;
  for (const [key, beside] of members) {
    if (/^(?:name|key|field|id|selector|query|label)$/i.test(key) && typeof beside === 'string' && isSecretName(beside)) return beside;
  }
  return name;
}

/** The same for one of the members of an object: yes, no, nothing and "tokens": 42 tell no secret. */
export function isSecretMember(member: string, value: unknown, members: [name: string, value: unknown][]): boolean {
  if (value == null || typeof value === 'boolean') return false;
  const name = nameOfMember(member, members);
  return !(typeof value === 'number' && name.endsWith('s')) && isSecretName(name);
}

/** A copy of data without what its members with secret names hold. Also redacts [secretKey, value] storage entry tuples. */
export function hideMembers<T>(data: T): T {
  if (Array.isArray(data)) {
    if (data.length === 2 && typeof data[0] === 'string' && isSecretName(data[0]) && data[1] != null && typeof data[1] !== 'boolean') {
      return [data[0], REDACTED] as T;
    }
    return data.map(hideMembers) as T;
  }
  if (!data || typeof data !== 'object') return data;
  const members = Object.entries(data);
  return Object.fromEntries(members.map(([name, value]) => [name, isSecretMember(name, value, members) ? REDACTED : hideMembers(value)])) as T;
}
