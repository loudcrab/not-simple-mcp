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
  ' (?:bearer|cvv|cvc|cvn|ccv|csc|ssn|t?otp|hmac|[mt]pin) | card verification (?:value|number) | pin (?!(?:id|color|colour|location|icon|board|map|position|mode|title|an?|this|the) )',
  ' social sec(?:urity)? |^ pass $| pass (?:word|phrase|code)s? | (?:seed|recovery) ?(?:phrase|words?) | mnemonic | security answer | connection ?string | code verifier | two factor $',
  '(?:api|access|private|secret|auth|client|encryption|decryption|signing|session|master|shared|subscription|consumer|app|application|account|licen[cs]e|recovery|functions|webhook|security|activation|network|wep|wpa|wi ?fi) ?keys? ',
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
  ' (?:memorable|secret) (?:word|information) | digit (?:code|pin) | e ?mail code | code to (?:log in|sign in|verify|confirm) | code (?:(?:that )?(?:we|you) (?:have |ve |just )?|was )?(?:sent|received|got|texted|emailed) | answer to (?:your |the )?(?:security|secret) question ',
  ' authenticator (?:app )?(?:code|key) | code (?:shown |displayed |generated )?(?:in|by|from) (?:your |the )?(?:\\S+ )?(?:authenticator|app) | (?:sent|texted|e ?mailed) (?:you )?(?:a|the|your) (?:\\S+ )?code | (?:emergency|scratch|rescue|temporary) codes? ',
  ' setup key | puk | service account (?:\\S+ )?key | digits (?:on|from) (?:the |your )?(?:back|reverse) ',
  // ru
  ' секретн[а-я]* (?:слов|фраз)| (?:сид|seed|кодов[а-я]*|мнемонич[а-я]*) фраз| фраз[а-я]* (?:для )?восстановления | ответ[а-я]* на (?:секретн|контрольн)[а-я]* вопрос',
  ' код[а-я]* (?:из (?:\\S+ )?цифр|(?:с|на) (?:обратнои|оборотнои) сторон|отправленн|которыи (?:мы |вам ))| \\S*значн[а-я]* код(?! (?:страны|региона|города) )',
  ' (?:резервн|запасн|временн|авариин)[а-я]* код| код[а-я]* (?:\\S+ )?(?:аутентификации|идентификации) | код[а-я]* из (?:\\S+ ){0,2}(?:уведомлени|сообщени|приложени)| (?:отправили|выслали|прислали) (?:вам )?(?:\\S+ )?код| цифр[а-я]* (?:на|с) (?:оборот|обратн)| цифр[а-я]* входящего ',
  ' (?:контрольн|проверочн)[а-я]* слов| секретн[а-я]* ответ| мнемоник| лицензионн[а-я]* ключ| ключ[а-я]* (?:подписи|лицензии|сети|от (?:\\S+ )?сети|wi ?fi) ',
  // de; a "tan" is an adverb in Spanish and a colour in English
  'geheim(?:zahl|wort|code) |^ (?:(?:ihre|deine|die|bitte|sms|push|photo|chip|i|m) ?)*tan (?:eingeben |nummer )?$|prufziffer | stelliger? code | code (?:ein )?den wir | code (?:aus|per) (?:der |dem |ihrer |ihrem )?(?:sms|e ?mail|app|nachricht) |antwort auf (?:die |ihre |deine )?(?:sicherheits|geheim)frage |wiederherstellungs ?phrase ',
  '^ (?:mobile |chip |app |push )?tan (?:aus|per|von) | mobile tan | transaktionsnummer |(?:freischalt|freigabe|entsperr|authentifizierungs|sicherungs|ersatz|notfall|faktor) ?codes? | code aus (?:\\S+ ){0,3}app |(?: |karten)prufnummer |(?: |kredit|debit|bank|giro|ec)karten nr |(?:sicherheits|geheim)antwort ',
  '(?:lizenz|wlan|netzwerk|wiederherstellungs|signatur|aktivierungs|client) ?schlussel | ziffern auf der ruckseite ',
  // es, pt, it, fr: "clave" is also the key of a product, so it stands alone, is typed, or has a word of a bank beside it
  '^ (?:(?:ingres|introdu|escrib|digit|tecle|cre|confirm|repit|cambi|elij|eleg|pon)\\S* )?(?:de nuevo )?(?:(?:la|tu|su|mi|una|nueva|otra) )*clave (?:(?:de nuevo|otra vez|nuevamente|actual|nueva|anterior|de siempre|personal|temporal|unica) )?$| nip ',
  ' clave (?:(?:de|del|la|tu|su) )*(?:internet|web|dinamica|cajero|banc|banca|bancaria|sms|tarjeta|app|operaciones|virtual|\\S* ?digitos) ',
  ' palavras? passe | code confidentiel | codice di controllo | (?:palabra|palavra|parola|mot) (?:secret|segret)| fras[ea] (?:(?:de |di )?recuper|semilla|semente|segret|secret)| phrase (?:de recuperation|secrete|mnemo)',
  ' (?:codigo|codice|code) (?:de |a |di )?(?:\\S+ )?(?:digitos|cifre|chiffres) | (?:codigo|codice|code) (?:(?:que|che) (?:\\S+ ){0,3}(?:envi|invi|envoy)|enviado |inviato |envoye |recibido |recebido |ricevuto |recu )',
  ' (?:respuesta|resposta|risposta|reponse) (?:(?:a|a la|alla|a sua|a tu|a votre) (?:pregunta|pergunta|domanda|question) (?:de |di )?(?:secret|segret|segur|sicur|securite)|secret|segret|(?:de |di )(?:segur|sicur|securite))',
  ' (?:codigos?|codici|codice|codes?) (?:(?:de|del|di|d|do|da|dell|l|la|della) )*(?:respaldo|backup|copia|secours|recuper|sblocco|desbloque|deblocage|emergenc|urgence|tempora|app |autenticador|doble factor|dos factores|valida|convalida|personnel )',
  ' (?:codigo|codice|code) (?:que|che) (?:\\S+ ){0,3}(?:recib|receb|ricev|rec)| (?:digitos|cifre|chiffres) (?:\\S+ ){1,3}(?:reverso|dorso|verso|dos|retro) |(?:^ no| (?:n|n o|nr)| no (?:de|do|della)) (?:(?:de|da|do|della|di|la) )*(?:tarjeta|cartao|carta|carte) ',
  ' (?:clave|chave|chiave|cle) (?:(?:de|da|di|d|del|la) )*(?:firma|assinatura|signature|licen|recuper|ripristin|crittograf|cripto|activation|activacion|ativacao|attivazione|wi ?fi|wpa|wep|red |rede |rete |reseau )',
  ' (?:secreto|segredo|segreto) (?:(?:de|del|do|di) )?(?:client|api|compart|condivis)|^ (?:secreto|segredo|segreto|rahasia) $| jetons? (?:(?:d|de) )?(?:acces|api|authent|secur|session|personnel|connexion)|^ (?:\\S+ )?(?:votre |le )?jeton $',
  ' parola d ordine | phrase de passe | frase (?:de|di) (?:contrasena|segur|sicur)',
  // id
  ' kode (?:\\S+ )?digit | kode yang (?:kami |di ?)?kirim| frasa (?:pemulihan|rahasia|benih) | kata rahasia | jawaban (?:rahasia|keamanan|pertanyaan (?:keamanan|rahasia)) | kode (?:dari (?:aplikasi|sms|e ?mail)|cadangan|sementara|darurat) | digit (?:\\S+ )?(?:di )?(?:belakang|balik) | kunci (?:lisensi|enkripsi|pemulihan|aktivasi|jaringan|wi ?fi|tanda tangan) | rahasia (?:klien|bersama) ',
  // hi
  'सीवीवी|सीवीसी|गुप्त (?:कोड|शब्द|उत्तर)|अंकों (?:का|वाला) कोड|भेजा गया कोड|कार्ड सत्यापन|(?:रिकवरी|सीड) (?:वाक्यांश|फ\u093c?्रेज\u093c?)|(?:सुरक्षा|गुप्त) प्रश्न का (?:उत्तर|जवाब)',
  '(?:बैकअप|रिकवरी|एसएमएस|अस्थायी) कोड|कार्ड के पीछे|एमपिन|सुरक्षा (?:उत्तर|जवाब)|(?:एन्क्रिप्शन|लाइसेंस|रिकवरी|सक्रियण|हस्ताक्षर) कुंजी|पासफ\u093c?्रेज\u093c?|सीक्रेट',
  // ja
  '合言葉|セキュリティ ?番号|秘密の質問の(?:答|回答)|桁の ?コード|(?:送信された|届いた) ?コード|(?:リカバリー?|シード|復元) ?フレーズ',
  '認証アプリ|暗証|(?:リカバリー?|復旧|復元|回復|予備|一時) ?コード|カード(?:の)?裏|(?:pin|ピン) ?(?:コード|番号)|秘密の(?:答え|言葉)|合い言葉|桁の(?:番号|数字)|(?:暗号化?|ライセンス|リカバリー?|復旧|復元|回復|事前共有|署名|アクティベーション) ?(?:キー(?!ワード)|鍵)',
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
  ' (?:loyalty|member|membership|library|bonus|club|rewards?|discount|id|identity|student|employee|staff|health|medical|medicare|insurance|sim|ration|residence|green|access) card (?:num|number|no|nr) | (?:booking|reservation|order|flight) confirmation (?:code|number) '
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
  ' подтверждения (?:брон|заказ)| номер[а-я]* карты (?:лояльности|постоянного)',
  // de
  ' (?:maximal\\S*|max|anzahl|lange|dauer|gultigkeit\\S*) (?:\\S+ ){0,2}(?:token|passw|kennw|schlussel)|(?: |passwort|kennwort|token)(?:lange|hinweis|dauer|typ|anzahl|richtlinien?|gultigkeit|ablauf|adresse|starke|limit|preis|regeln?|verlauf|beschreibung) $| lauft (?:\\S+ )*ab | (?:ablauf|laufzeit|betreff|beschreibung|name|lange|anzahl)\\S* (?:der|des) | limit pro ',
  '(?:buchungs|reservierungs|bestell)\\S*code |(?:kunden|bonus|treue|mitglieds|bibliotheks) ?kartennummer ',
  // es, pt, it, fr
  '^ (?:\\S+ )?(?:longitud|duracion|validez|caducidad|pista|politica|cantidad|maximo|fortaleza|direccion|saldo|precio|comprimento|tamanho|duracao|validade|dica|quantidade|forca|endereco|preco|lunghezza|durata|validita|scadenza|suggerimento|quantita|robustezza|indirizzo|prezzo|longueur|taille|duree|validite|indice|regles?|force|adresse|solde|prix|tipo|type|vencimiento|expiracion|vencimento|expiracao|expiration|anciennete|simbolo|symbole|limite|presupuesto|orcamento|intentos|tentativas|tentatives|tentativi|regras|reglas|regole|requisit[oi]s?|asunto|assunto|objet|oggetto|descripcion|descricao|descrizione|description|historial|url|dias|giorni|jours) (?:\\S+ )?(?:de|del|du|des|d|da|do|dos|das|di|della|dei|dell|per|para|pour) ',
  ' (?:caduca|expira|vence|scade|expire) |^ (?:lunghezza|scadenza|tentativi|requisiti|regole|storico) (?:minima |massima )?(?:password|token|pin) | (?:longitud|longueur|comprimento|lunghezza) (?:minim|maxim|massim)',
  ' (?:numero|nombre) (?:\\S+ )?(?:de|di) (?:tokens?|codigos|codici|codes) | (?:confirmacion|confirmacao|confirmation|conferma) (?:(?:de|da|do|della|di|du|la|dell) )*(?:reserva|pedido|commande|prenotazione|ordine)',
  ' (?:numero|num) (?:(?:de|da|do|della|di|la) )*(?:tarjeta|cartao|carta|carte) (?:(?:de|di|da|d) )?(?:f[ie]d|lealtad|socio|membr|identi|puntos|pontos|punti|biblio)',
  // id
  ' (?:panjang|masa berlaku|petunjuk|kebijakan|jumlah|jenis|tipe|kekuatan|batas|maksimum|maksimal|maks|percobaan|aturan|persyaratan|subjek|simbol|deskripsi|riwayat|url|tautan|kedaluwarsa) (?:\\S+ )?(?:kata sandi|sandi|token|kode|kunci|kartu) | (?:alamat|saldo|harga) token | konfirmasi (?:pemesanan|pesanan|reservasi|booking) | (?:kedaluwarsa|kadaluarsa) (?:dalam |pada )?$| nomor kartu (?:anggota|member|identitas) ',
  // hi
  '(?:लंबाई|लम्बाई|संकेत|सीमा|अवधि|प्रकार|नाम|मजबूती|समाप्ति|वैधता|कीमत|मूल्य|नियम|विवरण) $|(?:इनपुट|आउटपुट|प्रति \\S+) टोकन|टोकन (?:की )?संख्या|अधिकतम टोकन|टोकन पता|(?:बुकिंग|ऑर्डर|आरक्षण) (?:की )?पुष्टि|(?:सदस्यता|लॉयल्टी|पहचान) कार्ड (?:नंबर|संख्या)',
  // ja
  '(?:長さ|文字数|ヒント|期限|期間|上限|トークン数|種類|タイプ|名|名前|トークンアドレス|強度|ポリシー|説明|価格|単価|シンボル|回数|条件|規則|ルール|間隔|履歴|送信先|件名) $|(?:入力|出力|最大|合計) ?トークン|(?:予約|注文)の?確認|(?:会員|ポイント|メンバーズ) ?カード ?番号',
  // ko
  '(?:길이|힌트|기간|시간|만료일?|개수|토큰 ?수|유형|종류|이름|토큰 ?주소|한도|강도|정책|설명|가격|단가|심볼|주기|횟수|규칙|조건|예산|기록|제목) $|(?:입력|출력|최대) ?토큰|(?:예약|주문) ?확인|(?:멤버십|회원|포인트) ?카드 ?번호'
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
  '^ what (?:\\S+ )+for $| link $|^ (?:name (?:of|for|des|der|vom)|имя|название|nom (?:d|de|du|des)|nombre (?:de|del)|nome (?:d|de|da|do|di|del|della|dell)|nama) '
);
/** The words after one of these say what not to do: "Password (not your name)" asks for a password, "Never enter your password" does not. */
const NOT_RE = / (?:not|never|don t|не|никому|никогда|nicht|nie|niemals|nunca|jamais|jangan) /;
/** A mail address or a phone, and nothing else yet: "Phone (we send you a code)". */
const ONLY_CONTACT_RE = oneOf(
  ' (?:e ?mail|courriel|correo(?: electronico)?|почт[ауы]|(?:mobile |tele|cell ?)?phone|mobile|telefono?|telefone|telephone|celular|cellulare|movil|portable|телефона?|telepon|ponsel|hp|telefonnummer|handynummer)(?: (?:address|adresse|number|no|id))? $',
  '(?:ईमेल|(?:मोबाइल|फ\u093c?ोन) नंबर|メールアドレス|(?:電話|携帯)番号|이메일(?: ?주소)?|(?:전화|휴대폰|핸드폰) ?번호) $'
);
/** The number of a card is a secret when it is a card for paying, and there are many others. */
const PAYING = '(?:credit|debit|bank|gift|payment|pay|prepaid|virtual|visa|mastercard|master|maestro|amex|american express|business|corporate|digit|new|your|the|full|valid|enter|type|card|and|or|by|of|my|this|a)';
const OTHER_CARD_RE = oneOf(
  ` (?!${PAYING} )\\S+ card (?:num|number|no|nr) `,
  ' номер[а-я]* карты (?!(?:для|или|и|с|на|клиента|получателя|отправителя|плательщика|visa|мир|mastercard|банка|списания|зачисления|оплаты) )\\S',
  '(?<! |kredit|debit|bank|giro|ec|geschenk)karten ?nummer | (?!(?:ihre|deine|die|der|neue|ec|visa|mastercard|maestro|stellige|bitte|und|oder|giro|bank) )\\S+ kartennummer ',
  ' (?:numero|num|n|no|nr) (?:(?:de|da|do|della|di|la|votre|tu|su) )*(?:tarjeta|cartao|carta|carte) (?!(?:(?:de|del|di|da|do|d|la|l) )*(?:credit|debit|banc|bleu|pag|paiement|regal|present|cadeau|visa|master|prepa|virtual|valid|y |e |et |o |ou |sin |sem |para |tu |su |\\S* ?digit))\\S',
  ' (?:nomor|no) kartu (?!(?:kredit|debit|atm|bank|anda|visa|mastercard|pembayaran|hadiah|prabayar) )\\S',
  ' (?!(?:क्रेडिट|डेबिट|बैंक|एटीएम|गिफ्ट|भुगतान|अपना|आपका|वीज़ा|का) )\\S+ कार्ड (?:नंबर|नम्बर|संख्या)',
  '(?<! |クレジット|デビット|キャッシュ|銀行|ギフト|プリペイド|決済|支払い|お|の)カード ?番号',
  '(?<! |신용|체크|직불|은행|결제|선불|기프트|보안)카드 ?번호| (?!(?:신용|체크|직불|은행|결제|선불|기프트|보안|내|새) )\\S+ 카드 ?번호'
);
/** Beside these a field for numbers asks how many or how long. A label with a digit says how the secret looks: "PIN, 4 digits, valid for 10 minutes". */
const MEASURE_RE = oneOf(
  ' (?:tokens|days|hours|minutes|seconds|expir\\S*|length|lifetime|limit|size|count|interval|rotation|attempts|age) ',
  ' (?:токенов|дн(?:и|еи)|час[аов]*|минут[аы]?|секунд[аы]?|срок[а-я]*|длина|лимит|tagen?|stunden|minuten|sekunden|dias|horas|minutos|segundos|jetons|jours|heures|secondes|giorni|ore|minuti|secondi|hari|jam|menit|detik) ',
  '(?:lange|dauer) |दिन|घंटे|मिनट|सेकंड|日数|時間|分数|秒|文字数|일수|시간|(?:일|분|초) $'
);
const UNIT_RE = /^ (?:tokens|токенов|jetons) $/;
/** A label about a size, so that the one word in brackets behind it is its unit: "Context size (tokens)". */
const SIZE_RE = /size|length|limit|budget|context|contest|dimens|lungh|ukuran|panjang|batas|jumlah|サイズ|長|上限|コンテキスト|크기|길이|한도|컨텍스트|आकार|सीमा|लंबाई/;
/** Two things in one label: "Login / Card number", "Card number, 16 digits". */
const PHRASES_RE = /[/:,\n•、，：]|(?<=\p{L}{4})\. /u;
/** What stands in brackets or after a dash is a part of its own. */
const PARTS_RE = /[()（）[\]［］【】;；|–—]| - /;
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
  return secrets.some((secret) => secret.test(words)) && ![ORDINARY_RE, ABOUT_IN_CODE_RE, BESIDE_SECRET_RE].some((other) => other.test(words));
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

function isSecretLabel(label: string): boolean {
  if (label.length > MAX_QUESTION * 2) return false;
  const parts = label.split(PARTS_RE);
  const said = parts.map(saidIn);
  // "Chunk size (tokens)": a unit asks for nothing.
  const at = said.findIndex((part, i) => namesSecret(part) && !(i && (UNIT_RE.test(part) || (/^ \S+ $/.test(part) && SIZE_RE.test(said[0])))));
  const asked = said[at];
  if (!asked || asked.length > (TYPE_RE.test(asked) ? MAX_QUESTION : MAX_LABEL)) return false;
  if (OTHER_CARD_RE.test(asked) && !parts[at].split(PHRASES_RE).map(saidIn).some((phrase) => namesSecret(phrase) && !OTHER_CARD_RE.test(phrase))) return false;
  const first = saidIn(parts[0].split(/[,、，]/)[0]);
  if (ONLY_CONTACT_RE.test(first) && !namesSecret(first)) return false;
  return ![ORDINARY_RE, ABOUT_LABEL_RE, CONTACT_LABEL_RE, OTHER_LABEL_RE].some((other) => other.test(asked));
}

/** The placeholder and the title of a field that has a label are often an example, "My API key" for "Name of the key", so they have to ask themselves. */
const HINT_RE = /^ (?:(?:please |bitte )?(?:enter|type|paste|your|the|confirm|repeat|введите|вставьте|ваш\S*|geben|ihr\S*|introdu\S*|ingres\S*|digit\S*|insir\S*|inser\S*|saisi\S*|entrez|votre|tu|su|masukkan) |(?:\S+ ){1,2}$|(?:credit|debit|bank) card number )/;

/** One of the labels asks for a secret. */
function asksForSecret(el: Element, type: string): boolean {
  const texts = labelsOf(el);
  const hints = texts.splice(-2);
  const hasLabel = texts.some((text) => wordsOf(text).trim());
  const asking = [...texts, ...hints.filter((hint) => !hasLabel || HINT_RE.test(wordsOf(hint)))].filter(isSecretLabel);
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
  if (!autocomplete.includes('postal-code') && ['name', 'id'].some((name) => isSecretFieldName(el.getAttribute(name) || ''))) return true;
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
