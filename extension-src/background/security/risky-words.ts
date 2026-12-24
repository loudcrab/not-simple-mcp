// Words on a button after which there is no way back: money, a message, something deleted or signed.
// A help for the person and not a complete list: a page can name its buttons as it likes.

/** Paying, deleting and sending: a number in brackets here is how much is affected, not a badge count. */
const COUNTED_WORDS = [
  // English
  'pay(?:ments?|outs?)?|buy|check ?out|purchase|(?<!sort )order(?! by)|book now|donate|transfer|wire|withdraw',
  '(?:re|un)?send',
  'delete|remove|destroy|drop(?! ?(?:down|zone))|purge|erase|trash|reset(?! (?:zoom|view|layout|search|sort|filters?)(?!\\p{L}))|terminate',
  // Russian
  'оплат(?:ить|ите|ой|и|а|у|е)|куп(?:ить|ите|и)|заказать|закажите|оформ(?:ить|ите|и) заказ|забронир(?:овать|уйте)|перевести|переведите|перевод(?! (?:текста|страницы|с \\p{L}+[сц]кого))',
  'отправ(?:ить|ьте|ь|лять|ляйте|ка)',
  'удал(?:ить|ите|и|ять|яйте|ение)|стереть|сотрите|очист(?:ить|ите)(?! (?:фильтр|поиск))',
  // German
  'bezahlen|jetzt zahlen|kaufen|bestellen|senden|absenden|abschicken|löschen|überweisen',
  // Spanish and Portuguese
  'pagar|comprar|(?:realizar|hacer|fazer|finalizar) (?:el |o )?pedido|enviar|eliminar|borrar|excluir|apagar|transferir',
  // French
  'payer|acheter|commander|passer (?:la |ma )?commande|envoyer|supprimer|transférer',
  // Italian
  'paga|acquista|compra|ordina ora|invia|elimina|cancella|trasferisci',
  // Indonesian; "pesan" alone is a message
  'bayar|beli|pesan sekarang|kirim|hapus',
  // Hindi
  '(?:भुगतान|ऑर्डर|ट्रांसफ़र|ट्रांसफर) करें|ख़?रीदें|भेजें|हटाए[ंँ]|मिटाए[ंँ]',
  // Korean
  '(?:결제|구매|주문|전송|삭제|송금|이체)(?:하기)?(?! (?:내역|수단|정보))|보내기',
];

/** Other irreversible actions where a trailing "(3)" is a badge count like "Reply (3)". */
const OTHER_RISKY_WORDS = [
  // English
  '(?:re|un)?(?:deploy|publish|subscribe)|reply|(?<!\\p{L} )post(?! (?:title|date|type))|approve|merge|accept (?:the )?offer|sign(?! (?:in|up|out|on)(?!\\p{L}))',
  'cancel (?:\\p{L}+ )?subscription|close (?:\\p{L}+ )?account',
  // Russian
  'ответ(?:ить|ьте)|опублик(?:овать|уйте|уй)|подтверд(?:ить|ите|и)|(?:под|от)писать(?:ся)?|отмен(?:ить|ите) (?:\\p{L}+ )?подписку',
  // German
  'veröffentlichen|unterschreiben|unterzeichnen|kündigen',
  // Spanish and Portuguese
  'publicar|firmar|assinar|cancelar (?:\\p{L}+ )?(?:suscripción|assinatura)',
  // French
  "publier|signer|résilier|annuler (?:l['’]|mon )?abonnement",
  // Italian; "Firma" alone is a company in German
  "pubblica|firma (?:ora|il|la)|annulla (?:l['’])?abbonamento|disdici",
  // Indonesian
  'terbitkan|publikasikan|tanda ?tangani|(?:batalkan |berhenti ber)langganan',
  // Hindi
  '(?:प्रकाशित|हस्ताक्षर|सदस्यता रद्द) करें',
  // Korean
  '(?:게시|서명)(?:하기)?(?! (?:내역|수단|정보))|구독 (?:취소|해지)',
];

/** Written without spaces: the verb stands alone or after a particle. */
const JAPANESE_COUNTED = '(?<=を|すぐ|\\P{L}|^)(?:(?:購入|注文|送信|削除|送金)(?:する)?|支払う|送る|振り込む|(?<=(?:購入|注文|支払い?)を)確定(?:する)?)(?!\\p{L})';
const JAPANESE_OTHER = '(?<=を|すぐ|\\P{L}|^)(?:公開|署名|解約)(?:する)?(?!\\p{L})';
const toPattern = (words: string[], ja: string) =>
  new RegExp(`(?<![\\p{L}\\p{M}])(?:${words.join('|')})(?![\\p{L}\\p{M}])|${ja}`.normalize('NFC'), 'iu');

const RISKY = toPattern([...COUNTED_WORDS, ...OTHER_RISKY_WORDS], `${JAPANESE_COUNTED}|${JAPANESE_OTHER}`);
const COUNTED = toPattern(COUNTED_WORDS, JAPANESE_COUNTED);

const normalize = (text: string) =>
  text.normalize('NFC').replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2').replace(/[\s_-]+/g, ' ');

/** Whole words only: "sender" and "dropdown" are harmless. `deleteAll` and `delete-all` are "delete all". */
export const isDangerous = (text: string) => RISKY.test(normalize(text));

/** Strips a trailing badge count such as "Reply (3)", but keeps it for paying, deleting and sending. */
export const withoutBadgeCount = (text: string) =>
  COUNTED.test(normalize(text)) ? text : text.replace(/ ?\(\d+\+?\)$/, '');
