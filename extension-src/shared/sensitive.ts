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

/** A table repeats its labels in every row, and a page is looked through many times. */
function remembered<Result>(read: (text: string) => Result) {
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
const wordsOf = remembered((text: string): string => {
  const plain = inParts(text).replace(/[\u0300-\u036f]/g, '').normalize('NFKC');
  const parted = plain.replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2');
  const named = parted.toLowerCase().replace(/(?<!\d)2 ?fa(?![a-z\d])/g, ' two factor ');
  return ` ${named.replace(BESIDE_LATIN_RE, ' ').replace(/[^\p{L}\p{M}]+/gu, ' ').trim()} `;
});
const oneOf = (...patterns: string[]) => new RegExp(patterns.join('|'));

/** A secret in a name in code and in a text for people. The languages are those of the interface. */
const SECRET_RE = oneOf(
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
/** What people are asked for in words that are no names in code. */
const SECRET_LABEL_RE = oneOf(
  ' (?:memorable|secret) (?:word|information) | digit (?:code|pin) | e ?mail code | code to (?:log in|sign in|verify|confirm) | code (?:(?:that )?(?:we|you) (?:have |ve |just )?|was )?(?:sent|received|got|texted|emailed) | answer to (?:your |the )?(?:security|secret) question ',
  ' authenticator (?:app )?(?:code|key) | code (?:shown |displayed |generated )?(?:in|by|from) (?:your |the )?(?:\\S+ )?(?:authenticator|app) | (?:sent|texted|e ?mailed) (?:you )?(?:a|the|your) (?:\\S+ )?code | (?:emergency|scratch|rescue|temporary) codes? ',
  ' setup key | puk | service account (?:\\S+ )?key | digits (?:on|from) (?:the |your )?(?:back|reverse) ',
  // ru
  ' секретн[а-я]* (?:слов|фраз)| (?:сид|seed|кодов[а-я]*|мнемонич[а-я]*) фраз| фраз[а-я]* (?:для )?восстановления | ответ[а-я]* на (?:секретн|контрольн)[а-я]* вопрос',
  ' код[а-я]* (?:из (?:\\S+ )?цифр|(?:с|на) (?:обратнои|оборотнои) сторон|отправленн|которыи (?:мы |вам ))| \\S*значн[а-я]* код(?! (?:страны|региона|города) )',
  ' (?:резервн|запасн|временн|авариин)[а-я]* код| код[а-я]* (?:\\S+ )?(?:аутентификации|идентификации) | код[а-я]* из (?:\\S+ ){0,2}(?:уведомлени|сообщени|приложени)| (?:отправили|выслали|прислали) (?:вам )?(?:\\S+ )?код| цифр[а-я]* (?:на|с) (?:оборот|обратн)| цифр[а-я]* входящего ',
  ' (?:контрольн|проверочн)[а-я]* слов| секретн[а-я]* ответ| мнемоник| лицензионн[а-я]* ключ| ключ[а-я]* (?:подписи|лицензии|сети|трансляции|потока|стрима|от (?:\\S+ )?сети|wi ?fi) ',
  // de; a "tan" is an adverb in Spanish and a colour in English
  'geheim(?:zahl|wort|code) |^ (?:(?:ihre|deine|die|bitte|sms|push|photo|chip|i|m) ?)*tan (?:eingeben |nummer )?$|prufziffer | stelliger? code | code (?:ein )?den wir | code (?:aus|per) (?:der |dem |ihrer |ihrem )?(?:sms|e ?mail|app|nachricht) |antwort auf (?:die |ihre |deine )?(?:sicherheits|geheim)frage |wiederherstellungs ?phrase ',
  '^ (?:mobile |chip |app |push )?tan (?:aus|per|von) | mobile tan | transaktionsnummer |(?:freischalt|freigabe|entsperr|authentifizierungs|sicherungs|ersatz|notfall|faktor) ?codes? | code aus (?:\\S+ ){0,3}app |(?: |karten)prufnummer |(?:sicherheits|geheim)antwort ',
  '(?:lizenz|wlan|netzwerk|wiederherstellungs|signatur|aktivierungs|client|stream) ?schlussel | ziffern auf der ruckseite ',
  // es, pt, it, fr: "clave" is also the key of a product, so it stands alone, is typed, or has a word of a bank beside it
  '^ (?:(?:ingres|introdu|escrib|digit|tecle|cre|confirm|repit|cambi|elij|eleg|pon)\\S* )?(?:de nuevo )?(?:(?:la|tu|su|mi|una|nueva|otra) )*clave (?:(?:de nuevo|otra vez|nuevamente|actual|nueva|anterior|de siempre|personal|temporal|unica) )?$| nip ',
  ' clave (?:(?:de|del|la|tu|su) )*(?:internet|web|dinamica|cajero|banc|banca|bancaria|sms|tarjeta|app|operaciones|virtual|\\S* ?digitos) ',
  ' palavras? passe | code confidentiel | codice di controllo | (?:palabra|palavra|parola|mot) (?:secret|segret)| fras[ea] (?:(?:de |di )?recuper|semilla|semente|segret|secret)| phrase (?:de recuperation|secrete|mnemo)',
  ' (?:codigo|codice|code) (?:de |a |di )?(?:\\S+ )?(?:digitos|cifre|chiffres) | (?:codigo|codice|code) (?:(?:que|che) (?:\\S+ ){0,3}(?:envi|invi|envoy)|enviado |inviato |envoye |recibido |recebido |ricevuto |recu )',
  ' (?:respuesta|resposta|risposta|reponse) (?:(?:a|a la|alla|a sua|a tu|a votre) (?:pregunta|pergunta|domanda|question) (?:de |di )?(?:secret|segret|segur|sicur|securite)|secret|segret|(?:de |di )(?:segur|sicur|securite))',
  ' (?:codigos?|codici|codice|codes?) (?:(?:de|del|di|d|do|da|dell|l|la|della) )*(?:respaldo|backup|copia|secours|recuper|sblocco|desbloque|deblocage|emergenc|urgence|tempora|app |autenticador|doble factor|dos factores|valida|convalida|personnel )',
  ' (?:codigo|codice|code) (?:que|che) (?:\\S+ ){0,3}(?:recib|receb|ricev|rec)| (?:digitos|cifre|chiffres) (?:\\S+ ){1,3}(?:reverso|dorso|verso|dos|retro) |(?:^ no| (?:n|n o|nr)| no (?:de|do|della)) (?:(?:de|da|do|della|di|la) )*(?:tarjeta|cartao|carta|carte) ',
  ' (?:clave|chave|chiave|cle) (?:(?:de|da|di|d|del|la|dello) )*(?:stream|transmi|emision|diffusion|flux|firma|assinatura|signature|licen|recuper|ripristin|crittograf|cripto|activation|activacion|ativacao|attivazione|wi ?fi|wpa|wep|red |rede |rete |reseau )',
  ' (?:secreto|segredo|segreto) (?:(?:de|del|do|di) )?(?:client|api|compart|condivis)|^ (?:secreto|segredo|segreto|rahasia) $| jetons? (?:(?:d|de) )?(?:acces|api|authent|secur|session|personnel|connexion)|^ (?:\\S+ )?(?:votre |le )?jeton $',
  ' parola d ordine | phrase de passe | frase (?:de|di) (?:contrasena|segur|sicur)',
  // id
  ' kode (?:\\S+ )?digit | kode yang (?:kami |di ?)?kirim| frasa (?:pemulihan|rahasia|benih) | kata rahasia | jawaban (?:rahasia|keamanan|pertanyaan (?:keamanan|rahasia)) | kode (?:dari (?:aplikasi|sms|e ?mail)|cadangan|sementara|darurat) | digit (?:\\S+ )?(?:di )?(?:belakang|balik) | kunci (?:stream(?:ing)?|siaran|lisensi|enkripsi|pemulihan|aktivasi|jaringan|wi ?fi|tanda tangan) | rahasia (?:klien|bersama) ',
  // hi
  'सीवीवी|सीवीसी|गुप्त (?:कोड|शब्द|उत्तर)|अंकों (?:का|वाला) कोड|भेजा गया कोड|कार्ड सत्यापन|(?:रिकवरी|सीड) (?:वाक्यांश|फ\u093c?्रेज\u093c?)|(?:सुरक्षा|गुप्त) प्रश्न का (?:उत्तर|जवाब)',
  '(?:बैकअप|रिकवरी|एसएमएस|अस्थायी) कोड|कार्ड के पीछे|एमपिन|सुरक्षा (?:उत्तर|जवाब)|(?:एन्क्रिप्शन|स्ट्रीम|लाइसेंस|रिकवरी|सक्रियण|हस्ताक्षर) कुंजी|पासफ\u093c?्रेज\u093c?|सीक्रेट',
  // ja
  '合言葉|セキュリティ ?番号|秘密の質問の(?:答|回答)|桁の ?コード|(?:送信された|届いた) ?コード|(?:リカバリー?|シード|復元) ?フレーズ',
  '認証アプリ|暗証|(?:リカバリー?|復旧|復元|回復|予備|一時) ?コード|カード(?:の)?裏|(?:pin|ピン) ?(?:コード|番号)|秘密の(?:答え|言葉)|合い言葉|桁の(?:番号|数字)|(?:暗号化?|ライセンス|リカバリー?|復旧|復元|回復|事前共有|署名|アクティベーション|ネットワーク|ストリーム) ?(?:キー(?!ワード)|鍵)',
  // ko
  '자리 ?코드|(?:전송된|받은) ?코드|(?:복구|시드) ?(?:구문|문구)|니모닉|(?:보안|비밀) ?질문의? ?(?:답변|정답|답)',
  '(?:백업|복구|복원|임시|앱의?) ?코드|카드 ?뒷면|핀 ?번호|(?:암호화|라이선스|라이센스|복구|복원|서명|활성화|네트워크) ?키(?!워드)|패스프레이즈'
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
const ORDINARY_RE = oneOf(
  ' (?:max|maximum|min|minimum|total|prompt|completion|input|output|cached|reasoning|context|design|theme|colou?r|n|num|avg|average|stop|special|budget|remaining) (?:\\S+ ){0,2}tokens | tokens (?:per|used|remaining) | tokens? ids? $',
  ' (?:booking|reservation|order|flight) confirmation (?:code|number) '
);
/** What is said about a secret is not one: token_type, passwordRequired. */
const ABOUT_IN_CODE_RE =
  / (?:type|count|limit|usage|length|size|url|uri|endpoint|expir\S*|at|in|on|ttl|age|required|enabled|disabled|policy|rules?|strength|status|errors?|name|label|placeholder|(?<! id token )hint|questions?|holder|days|hours|minutes|seconds|address|amount|balance|price|symbol|decimals|contract|standard|ref|details|budget|supply|index|prefix|rate|ring|logo|source|visible|autocomplete|supported|attempts|history|requirements|version|arn|template|channel|algorithm|issuer|audience|scopes?|format|description|lifetime|lifespan|period|timeout|digits|method|subject|title|header name|key id|field id|last (?:used|set)|tokens? (?:list|chain id|price usd)|c[sv][cv] (?:check|result)|(?:accept|allow|enable|block) cookies) $/;
/** The names in code of what stands next to a secret in a form: forgot-password-email. */
const BESIDE_SECRET_RE = / (?:e ?mail|phone|user ?name) $/;
/** The same for people: "Password hint", "Length of the password". The words are fewer, because a label is a sentence: "Enter the password to sign in". */
const ABOUT_LABEL_RE = oneOf(
  '^(?!.* (?:answer|for|to) ).* (?:type|count|limit|usage|length|size|url|uri|endpoint|policy|rules?|strength|status|errors?|name|label|hint|holder|amount|balance|price|budget|symbol|decimals?|contract|standard|manager|questions?) $',
  '^(?!.* (?:answer|for|to) ).* (?:description|complexity|requirements|history|attempts|scopes?|audience|issuer|algorithm|version|path|arn|prefix|header|selector|column|attribute|template|subject|title|supply|allocation|quantity|period|timeout|method|expires|key id) $',
  '^ (?:title|description|text|purpose|owner|path|subject|header name) (?:of|for|to) | (?:words|digits|characters|letters) in | password protected | (?:every|каждые|alle|cada|tous les|ogni|setiap) $| tokens? (?:limit|to (?:swap|sell|buy|send|receive|trade)) | pin message ',
  // Counted: "Price per 1K tokens", "Chunk size (tokens)". Several access tokens are secrets all the same.
  '(?<! (?:access|refresh|api|auth|bearer|session|security|personal|secret|backup|recovery|доступа|de|d)) (?:tokens|jetons) (?!(?:de |d )?(?:for|acces|api|authent)|доступа )| токен(?:ов|ы|ах|ами) (?!доступа |api )',
  ' token (?:al|per|di (?:input|output)|massim\\S*|maksim\\S*|masukan|keluaran) | (?:limite|budget|massimo|batas|anggaran) (?:di )?token | (?:harga|prezzo) .*token ',
  ' (?:token|contract) address $| (?:expiration|expiry|expires after|lifetime|lifespan|ttl|age|duration|validity)(?: (?:period|time|date))?(?: (?:in )?(?:days|hours|minutes|seconds))? $| per token | (?:number|amount|length|type) of (?:\\S+ )?(?:tokens?|passwords?|codes|keys) |^ pin code $| (?:postal|area|city|delivery) pin code ',
  // ru
  ' (?:длин[ауы]|срок[а-я]*|дат[аы]|подсказк[а-я]*|количеств[а-я]*|число|лимит[а-я]*|максим[а-я]*|макс|типа?|сложность|надежность|требования|политика|правила|описание|символ|истори[яю]|тема|ссылка) (?:\\S+ ){0,3}(?:парол|токен|ключ|код|пин)| (?:адрес|баланс|цена|стандарт) токен| истекает ',
  ' подтверждения (?:брон|заказ)',
  // de
  ' (?:maximal\\S*|max|anzahl|lange|dauer|gultigkeit\\S*) (?:\\S+ ){0,2}(?:token|passw|kennw|schlussel)|(?: |passwort|kennwort|token)(?:lange|hinweis|dauer|typ|anzahl|richtlinien?|gultigkeit|ablauf|adresse|starke|limit|preis|regeln?|verlauf|beschreibung) $| lauft (?:\\S+ )*ab | (?:ablauf|laufzeit|betreff|beschreibung|name|lange|anzahl)\\S* (?:der|des) | limit pro ',
  '(?:buchungs|reservierungs|bestell)\\S*code ',
  // es, pt, it, fr
  '^ (?:\\S+ )?(?:longitud|duracion|validez|caducidad|pista|politica|cantidad|maximo|fortaleza|direccion|saldo|precio|comprimento|tamanho|duracao|validade|dica|quantidade|forca|endereco|preco|lunghezza|durata|validita|scadenza|suggerimento|quantita|robustezza|indirizzo|prezzo|longueur|taille|duree|validite|indice|regles?|force|adresse|solde|prix|tipo|type|vencimiento|expiracion|vencimento|expiracao|expiration|anciennete|simbolo|symbole|limite|presupuesto|orcamento|intentos|tentativas|tentatives|tentativi|regras|reglas|regole|requisit[oi]s?|asunto|assunto|objet|oggetto|descripcion|descricao|descrizione|description|historial|url|dias|giorni|jours) (?:\\S+ )?(?:de|del|du|des|d|da|do|dos|das|di|della|dei|dell|per|para|pour) ',
  ' (?:caduca|expira|vence|scade|expire) |^ (?:lunghezza|scadenza|tentativi|requisiti|regole|storico) (?:minima |massima )?(?:password|token|pin) | (?:longitud|longueur|comprimento|lunghezza) (?:minim|maxim|massim)',
  ' (?:numero|nombre) (?:\\S+ )?(?:de|di) (?:tokens?|codigos|codici|codes) | (?:confirmacion|confirmacao|confirmation|conferma) (?:(?:de|da|do|della|di|du|la|dell) )*(?:reserva|pedido|commande|prenotazione|ordine)',
  // id
  ' (?:panjang|masa berlaku|petunjuk|kebijakan|jumlah|jenis|tipe|kekuatan|batas|maksimum|maksimal|maks|percobaan|aturan|persyaratan|subjek|simbol|deskripsi|riwayat|url|tautan|kedaluwarsa) (?:\\S+ )?(?:kata sandi|sandi|token|kode|kunci|kartu) | (?:alamat|saldo|harga) token | konfirmasi (?:pemesanan|pesanan|reservasi|booking) | (?:kedaluwarsa|kadaluarsa) (?:dalam |pada )?$',
  // hi
  '(?:लंबाई|लम्बाई|संकेत|सीमा|अवधि|प्रकार|नाम|मजबूती|समाप्ति|वैधता|कीमत|मूल्य|नियम|विवरण) $|(?:इनपुट|आउटपुट|प्रति \\S+) टोकन|टोकन (?:की )?संख्या|अधिकतम टोकन|टोकन पता|(?:बुकिंग|ऑर्डर|आरक्षण) (?:की )?पुष्टि',
  // ja
  '(?:長さ|文字数|ヒント|期限|期間|上限|トークン数|種類|タイプ|名|名前|トークンアドレス|強度|ポリシー|説明|価格|単価|シンボル|回数|条件|規則|ルール|間隔|履歴|送信先|件名) $|(?:入力|出力|最大|合計) ?トークン|(?:予約|注文)の?確認',
  // ko
  '(?:길이|힌트|기간|시간|만료일?|개수|토큰 ?수|유형|종류|이름|토큰 ?주소|한도|강도|정책|설명|가격|단가|심볼|주기|횟수|규칙|조건|예산|기록|제목) $|(?:입력|출력|최대) ?토큰|(?:예약|주문) ?확인'
);
/** The field asks for a mail address, a phone or a login, and says what it is good for: "Email to reset your password". */
const CONTACT_LABEL_RE = oneOf(
  '^ (?:please )?(?:(?:enter|type|provide) )?(?:your |the )?(?:user ?name|(?:(?:mobile |tele)?phone|mobile)(?: number)?|e ?mail)(?: address)?(?: or \\S+)? (?:for|to|where|(?:and )?we|so|used|linked) | (?:reset|recovery) (?:e ?mail|phone)(?: address| number)? $',
  '^ (?:(?:введите|укажите) )?(?:ваш[а-я]* |свои )?(?:(?:адрес|номер)[а-я]* )?(?:электронн[а-я]* )?(?:e ?mail|почт[ауы]|телефона?|логин) (?:для|чтобы|на котор|к котор|куда)',
  '^ (?:(?:bitte )?(?:geben sie )?(?:ihre|deine|die) )?(?:e ?mail(?: ?adresse)?|telefonnummer|handynummer|benutzername) (?:zum|zur|um|fur|an die) ',
  '^ (?:\\S+ )?(?:tu |su |el |seu |o |la tua |la |il tuo |votre |l )?(?:direccion de |numero de |numero di |endereco de |indirizzo |adresse )?(?:e ?mail|correo(?: electronico)?|courriel|telefono|telefone|telephone|celular) (?:para|per|pour|al que|em que|a cui) ',
  '^ (?:masukkan )?(?:alamat |nomor )?(?:e ?mail|telepon|ponsel|hp) (?:anda )?(?:untuk|guna|yang) ',
  '(?:ईमेल|मोबाइल नंबर|फ\u093c?ोन नंबर)(?: पता)?(?: दर्ज करें| डालें)? $|(?:メールアドレス|(?:電話|携帯)番号)(?:を ?(?:入力|記入)\\S*)? $|(?:이메일|(?:전화|휴대폰|핸드폰) ?번호)(?: ?주소)?을?를?(?: 입력\\S*)?(?: \\S*세요)? $'
);
/** A search, or the name of a secret: the field itself holds something else. */
const OTHER_LABEL_RE = oneOf(
  '^ (?:search|find|filter|look ?up|поиск|искать|наити|фильтр|suche|suchen|finden|filtern?|buscar?|busqueda|filtrar|recherche|rechercher|chercher|filtrer|cerca|cercare|ricerca|trova|filtra|pesquisar?|procurar|cari|pencarian|saring) ',
  ' (?:suchen|finden|filtern) $|खोज|検索|絞り込|검색',
  '^ (?:send|how|which|why|when|do|does|did|как|сколько|почему|когда|wie (?:viele?|oft|lang)|warum|wann|como|cuant[oa]s?|cuando|comment|combien|pourquoi|quand|quant[aio]s?|perche|quando|bagaimana|mengapa|kapan) ',
  '^ what (?:\\S+ )+for $| link $|^ (?:name (?:of|for|this|des|der|vom)|имя|название|nom (?:d|de|du|des)|nombre (?:de|del)|nome (?:d|de|da|do|no|di|del|della|dell)|nama) '
);
/** The words after one of these say what not to do: "Password (not your name)" asks for a password, "Never enter your password" does not. */
const NOT_RE = / (?:not|never|don t|не|никому|никогда|nicht|nie|niemals|nunca|jamais|jangan) /;
/** A mail address or a phone, and nothing else yet: "Phone (we send you a code)". */
const ONLY_CONTACT_RE = oneOf(
  ' (?:e ?mail|courriel|correo(?: electronico)?|почт[ауы]|(?:mobile |tele|cell ?)?phone|mobile|telefono?|telefone|telephone|celular|cellulare|movil|portable|телефона?|telepon|ponsel|hp|telefonnummer|handynummer)(?: (?:address|adresse|number|no|id))? $',
  '(?:ईमेल|(?:मोबाइल|फ\u093c?ोन) नंबर|メールアドレス|(?:電話|携帯)番号|이메일(?: ?주소)?|(?:전화|휴대폰|핸드폰) ?번호) $'
);
/** The number of a card is a secret, unless a word beside it says that nobody pays with this card: the one of a shop, a library, a phone. */
const OTHER_CARD_RE = oneOf(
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
/** Beside these a field for numbers asks how many or how long. A label with a digit says how the secret looks: "PIN, 4 digits, valid for 10 minutes". */
const MEASURE_RE = oneOf(
  ' (?:tokens|days|hours|minutes|seconds|expir\\S*|length|lifetime|limit|size|count|interval|rotation|attempts|age) ',
  ' (?:токенов|дн(?:и|еи)|час[аов]*|минут[аы]?|секунд[аы]?|срок[а-я]*|длина|лимит|tagen?|stunden|minuten|sekunden|dias|horas|minutos|segundos|jetons|jours|heures|secondes|giorni|ore|minuti|secondi|hari|jam|menit|detik) ',
  '(?:lange|dauer) |दिन|घंटे|मिनट|सेकंड|日数|時間|分数|秒|文字数|일수|시간|(?:일|분|초) $'
);
/** A label about a size, so that the one word in brackets behind it is its unit: "Context size (tokens)". */
const SIZE_RE = /size|length|limit|budget|context|contest|dimens|lungh|ukuran|panjang|batas|jumlah|サイズ|長|上限|コンテキスト|크기|길이|한도|컨텍스트|आकार|सीमा|लंबाई/;
/** What stands in brackets or after a dash is a part of its own, and so is how long a code is good for. */
const PARTS_RE = /[()（）[\]［］【】;；|–—]| - |[,.] (?=(?:expir|caduca|vence|scade|истека|действ|läuft|gültig|valid))/i;
/** A longer label is a sentence that only mentions a secret. */
const MAX_LABEL = 60;
/** Longer, and still a question: "Enter the 6-digit code we sent to your phone". */
const TYPE_RE = /^ (?:please )?(?:enter|type|введите|(?:bitte )?geben sie|introdu\S*|ingres\S*|digit\S*|escrib\S*|inseri\S*|insira|saisi\S*|entrez|masukkan) |दर्ज करें $|入力(?:してください)? $|입력\S*(?: \S*세요)? $/;
const MAX_QUESTION = 110;
const CC_DIGITS_RE = /^(?:\d[ -]*?){13,19}$/;
/** Fonts that draw every character as a dot. */
const MASKING_FONT_RE = /text-security|password|dotsfont/i;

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

const namesSecret = (words: string) => SECRET_RE.test(words) || SECRET_LABEL_RE.test(words);
/** The words of a label up to the first "not". */
const saidIn = (label: string) => wordsOf(label).replace(/ (?:required|optional|obligatori[oa]|obbligatori[oa]|opcional) $/, ' ').split(NOT_RE)[0].trimEnd() + ' ';

/** What a person reads as the name of a field asks for a password, a code, a card, a token or a key. */
export const isSecretLabel = remembered((label: string): boolean => {
  if (label.length > MAX_QUESTION * 2) return false;
  const parts = label.split(PARTS_RE);
  const said = parts.map(saidIn);
  // "Code (sent to your phone)" says it only as a whole.
  if (parts.length > 1 && !SIZE_RE.test(said[0])) said.push(saidIn(parts.join(' ')));
  // "Chunk size (tokens)": a unit asks for nothing.
  const asked = said.find((part, i) => namesSecret(part) && !(i && /^ \S+ $/.test(part) && SIZE_RE.test(said[0])));
  if (!asked || asked.length > (TYPE_RE.test(asked) ? MAX_QUESTION : MAX_LABEL)) return false;
  const first = saidIn(parts[0].split(/[,、，]/)[0]);
  if (ONLY_CONTACT_RE.test(first) && !namesSecret(first)) return false;
  return ![OTHER_CARD_RE, ORDINARY_RE, ABOUT_LABEL_RE, CONTACT_LABEL_RE, OTHER_LABEL_RE].some((other) => other.test(asked));
});

/** The placeholder and the title of a field that has a label are often an example, "My API key" for "Name of the key", so they have to ask themselves. */
const HINT_RE = /入力|입력|दर्ज|^ (?:(?:please |bitte )?(?:enter|type|paste|your|the|confirm|repeat|введите|вставьте|ваш\S*|geben|ihr\S*|introdu\S*|ingres\S*|digit\S*|insir\S*|inser\S*|saisi\S*|entrez|votre|tu|su|masukkan) |(?:\S+ ){1,2}$|(?:credit|debit|bank) card number )/;

const ONLY_CODE_RE = /^(?:code|код|codigo|codice|kode|कोड|コード|코드)$/;

/** One of the labels asks for a secret. */
function asksForSecret(el: Element, type: string): boolean {
  const texts = labelsOf(el);
  const hints = texts.splice(-2);
  // "Code" alone does not say which one. "SMS code" and "Your SMS code here": the hint says the same.
  const names = texts.map((text) => wordsOf(text).trim()).filter((name) => name && !ONLY_CODE_RE.test(name));
  const asks = (hint: string) => HINT_RE.test(hint) || names.length === 0 || names.some((name) => hint.includes(name));
  const asking = [...texts, ...hints.filter((hint) => asks(wordsOf(hint)))].filter(isSecretLabel);
  return asking.some((text) => type !== 'number' || /\d/.test(text) || !MEASURE_RE.test(wordsOf(text)));
}

/** Six boxes for one code: often only the first one says what it is. */
function isBoxOfSecret(el: Element): boolean {
  if (el.getAttribute('maxlength') !== '1') return false;
  const form = el.closest('form');
  const first = (form ?? (el.getRootNode() as Document)).querySelector(form ? 'input[maxlength="1"]' : 'input[maxlength="1"]:not(form *)');
  return Boolean(first && first !== el && isSecretField(first));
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
  // "Pincode" in one word is the postal code in India, also in a field the page calls pinCode.
  const isPostalCode = (name: string) => wordsOf(name) === ' pin code ' && labelsOf(el).some((label) => wordsOf(label) === ' pincode ');
  if (!autocomplete.includes('postal-code') && [el.getAttribute('name') || '', el.id].some((name) => isSecretFieldName(name) && !isPostalCode(name))) return true;
  const isOrdinary = /^(?:search|email|date|datetime-local|month|week|time)$/.test(type) || autocomplete.some((word) => ORDINARY_AUTOCOMPLETE_RE.test(word));
  return (!isOrdinary && (asksForSecret(el, type) || isBoxOfSecret(el))) || isMaskedByStyle(el);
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
  for (const { 0: letter, index } of text.matchAll(/\s+|[^\p{M}\uff9e\uff9f][\p{M}\uff9e\uff9f]*|[\p{M}\uff9e\uff9f]+/gu)) {
    for (let n = inOneCase(letter).length; n > 0; n--) letters.push([index, index + letter.length]);
  }
  return letters;
}

const hexDigit = (code: number) =>
  code >= 48 && code <= 57 ? code - 48 : code >= 65 && code <= 70 ? code - 55 : code >= 97 && code <= 102 ? code - 87 : -1;

function percentByte(text: string, at: number): number {
  if (at + 2 >= text.length || text.charCodeAt(at) !== 37) return -1;
  const hi = hexDigit(text.charCodeAt(at + 1));
  const lo = hexDigit(text.charCodeAt(at + 2));
  return hi < 0 || lo < 0 ? -1 : (hi << 4) | lo;
}

/** Decodes one valid UTF-8 `%XX` sequence at `at`, or null when it is not valid UTF-8. */
function percentChar(text: string, at: number): [char: string, end: number] | null {
  const b0 = percentByte(text, at);
  if (b0 < 0) return null;
  if (b0 < 0x80) return [String.fromCharCode(b0), at + 3];
  if (b0 >= 0xc2 && b0 <= 0xdf) {
    const b1 = percentByte(text, at + 3);
    if (b1 < 0x80 || b1 > 0xbf) return null;
    return [String.fromCodePoint(((b0 & 0x1f) << 6) | (b1 & 0x3f)), at + 6];
  }
  if (b0 >= 0xe0 && b0 <= 0xef) {
    const b1 = percentByte(text, at + 3);
    const b2 = percentByte(text, at + 6);
    if (b1 < 0x80 || b1 > 0xbf || b2 < 0x80 || b2 > 0xbf || (b0 === 0xe0 && b1 < 0xa0) || (b0 === 0xed && b1 >= 0xa0)) return null;
    return [String.fromCodePoint(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f)), at + 9];
  }
  if (b0 >= 0xf0 && b0 <= 0xf4) {
    const b1 = percentByte(text, at + 3);
    const b2 = percentByte(text, at + 6);
    const b3 = percentByte(text, at + 9);
    if (b1 < 0x80 || b1 > 0xbf || b2 < 0x80 || b2 > 0xbf || b3 < 0x80 || b3 > 0xbf || (b0 === 0xf0 && b1 < 0x90) || (b0 === 0xf4 && b1 >= 0x90)) return null;
    return [String.fromCodePoint(((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)), at + 12];
  }
  return null;
}

/**
 * Decodes percent-encoded UTF-8 bytes and `+` in query strings (`?...` up to `#`, whitespace or markup delimiters).
 * With `withMap`, also returns the span `[start, end]` in `text` for every UTF-16 code unit of the decoded string.
 */
function decodeForMatch(text: string, withMap: false): string;
function decodeForMatch(text: string, withMap: true): { text: string; map: Place[] };
function decodeForMatch(text: string, withMap: boolean) {
  const chunks: string[] = [];
  const map: Place[] = [];
  let inQuery = false;
  let runStart = 0;
  const flush = (end: number) => {
    if (end <= runStart) return;
    chunks.push(text.slice(runStart, end));
    if (withMap) for (let j = runStart; j < end; j++) map.push([j, j + 1]);
  };
  for (let i = 0; i < text.length; ) {
    const code = text.charCodeAt(i);
    if (code === 63) {
      inQuery = true;
      i++;
    } else if (inQuery && (code === 35 || code <= 32 || code === 34 || code === 60 || code === 62)) {
      inQuery = false;
      i++;
    } else if (inQuery && code === 43) {
      flush(i);
      chunks.push(' ');
      if (withMap) map.push([i, i + 1]);
      i++;
      runStart = i;
    } else if (code === 37) {
      const decoded = percentChar(text, i);
      if (!decoded) {
        i++;
        continue;
      }
      flush(i);
      const [char, next] = decoded;
      chunks.push(char);
      if (withMap) for (let k = 0; k < char.length; k++) map.push([i, next]);
      i = next;
      runStart = i;
    } else {
      i++;
    }
  }
  flush(text.length);
  const out = chunks.length === 1 ? chunks[0] : chunks.join('');
  return withMap ? { text: out, map } : out;
}

/** What the person typed into a protected field. */
function protectedValues(): string[] {
  // shortcut: a value of up to 3 characters is hidden in fields only, or it would hide half of the page.
  return [...new Set((window.__nsmProtectedFields ?? []).map((field) => field.value.trim()).filter((value) => value.length > 3))];
}

/** The one place that compares: `text` without the `masked` texts, as they are, and without what the person typed, decoded and in any case. */
function hide(text: string, masked: string[] = []): string {
  const typed = protectedValues();
  if (typed.length === 0 && masked.length === 0) return text;
  if (text.includes(REDACTED)) return text.split(REDACTED).map((part) => hide(part, masked)).join(REDACTED);
  const places = masked.length ? [...new Set(masked)].flatMap((secret) => placesOf(secret, text)) : [];
  if (typed.length) {
    const mayDecode = text.includes('%') || (text.includes('+') && text.includes('?'));
    const decoded = mayDecode ? decodeForMatch(text, false) : text;
    const decodedChanged = decoded !== text;
    const anyCase = [...new Set(typed.filter(countsInAnyCase).map(inOneCase))];
    const exactOnly = typed.filter((value) => !countsInAnyCase(value));
    const exactFound = exactOnly.flatMap((secret) => placesOf(secret, decoded));
    const inDecoded = anyCase.length ? inOneCase(decoded) : '';
    const caseFound = anyCase.flatMap((secret) => placesOf(secret, inDecoded));
    if (exactFound.length || caseFound.length) {
      const map = decodedChanged ? decodeForMatch(text, true).map : null;
      const toOrig = (start: number, end: number): Place => (map ? [map[start][0], map[end - 1][1]] : [start, end]);
      for (const [start, end] of exactFound) places.push(toOrig(start, end));
      if (caseFound.length) {
        const letters = lettersOf(decoded);
        for (const [start, end] of caseFound) places.push(toOrig(letters[start][0], letters[end - 1][1]));
      }
    }
  }
  if (places.length === 0) return text;
  let out = '';
  let done = 0;
  for (const [start, end] of places.sort(([a], [b]) => a - b)) {
    if (start >= done) out += text.slice(done, start) + REDACTED;
    done = Math.max(done, end);
  }
  return out + text.slice(done);
}

export const hideProtected = (text: string): string => hide(text);

/** Every line of text that a sensitive element inside `root` holds. */
export function secretTexts(root: Element): string[] {
  const secrets = new Set<string>();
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
