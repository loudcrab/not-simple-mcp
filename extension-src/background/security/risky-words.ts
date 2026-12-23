// Words on a button after which there is no way back: money, a message, something deleted or signed.
// A help for the person and not a complete list: a page can name its buttons as it likes.

/** Whole words, each language on its own line. What follows in `(?! …)` makes an ordinary button of the word. */
const RISKY_WORDS = [
  // English
  'pay(?:ments?|outs?)?|buy|check ?out|purchase|(?<!sort )order(?! by)|book now|donate|transfer|wire|withdraw',
  '(?:re|un)?(?:send|deploy|publish|subscribe)|reply|(?<!\\p{L} )post(?! (?:title|date|type))|approve|merge|accept (?:the )?offer|sign(?! (?:in|up|out|on)(?!\\p{L}))',
  'delete|remove|destroy|drop(?! ?(?:down|zone))|purge|erase|trash|reset(?! (?:zoom|view|layout|search|sort|filters?)(?!\\p{L}))',
  'terminate|cancel (?:\\p{L}+ )?subscription|close (?:\\p{L}+ )?account',
  // Russian
  'оплат(?:ить|ите|ой|и|а|у|е)|куп(?:ить|ите|и)|заказать|закажите|оформ(?:ить|ите|и) заказ|забронир(?:овать|уйте)|перевести|переведите|перевод(?! (?:текста|страницы|с \\p{L}+[сц]кого))',
  'отправ(?:ить|ьте|ь|лять|ляйте|ка)|ответ(?:ить|ьте)|опублик(?:овать|уйте|уй)|подтверд(?:ить|ите|и)|(?:под|от)писать(?:ся)?',
  'удал(?:ить|ите|и|ять|яйте|ение)|стереть|сотрите|очист(?:ить|ите)(?! (?:фильтр|поиск))|отмен(?:ить|ите) (?:\\p{L}+ )?подписку',
  // German
  'bezahlen|jetzt zahlen|kaufen|bestellen|senden|absenden|abschicken|löschen|veröffentlichen|unterschreiben|unterzeichnen|kündigen|überweisen',
  // Spanish and Portuguese
  'pagar|comprar|(?:realizar|hacer|fazer|finalizar) (?:el |o )?pedido|enviar|eliminar|borrar|excluir|apagar|publicar|firmar|assinar|transferir',
  'cancelar (?:\\p{L}+ )?(?:suscripción|assinatura)',
  // French
  "payer|acheter|commander|passer (?:la |ma )?commande|envoyer|supprimer|publier|signer|résilier|annuler (?:l['’]|mon )?abonnement|transférer",
  // Italian; "Firma" alone is a company in German
  "paga|acquista|compra|ordina ora|invia|elimina|cancella|pubblica|firma (?:ora|il|la)|annulla (?:l['’])?abbonamento|disdici|trasferisci",
  // Indonesian; "pesan" alone is a message
  'bayar|beli|pesan sekarang|kirim|hapus|terbitkan|publikasikan|tanda ?tangani|(?:batalkan |berhenti ber)langganan',
  // Hindi
  '(?:भुगतान|ऑर्डर|प्रकाशित|हस्ताक्षर|ट्रांसफ़र|ट्रांसफर|सदस्यता रद्द) करें|ख़?रीदें|भेजें|हटाए[ंँ]|मिटाए[ंँ]',
  // Korean
  '(?:결제|구매|주문|전송|삭제|게시|서명|송금|이체)(?:하기)?(?! (?:내역|수단|정보))|보내기|구독 (?:취소|해지)',
];
/** Written without spaces: the verb stands alone or after a particle. */
const JAPANESE = '(?<=を|すぐ|\\P{L}|^)(?:(?:購入|注文|送信|削除|公開|署名|解約|送金)(?:する)?|支払う|送る|振り込む|(?<=(?:購入|注文|支払い?)を)確定(?:する)?)(?!\\p{L})';
const RISKY = new RegExp(`(?<![\\p{L}\\p{M}])(?:${RISKY_WORDS.join('|')})(?![\\p{L}\\p{M}])|${JAPANESE}`.normalize('NFC'), 'iu');

/** Whole words only: "sender" and "dropdown" are harmless. `deleteAll` and `delete-all` are "delete all". */
export const isDangerous = (text: string) =>
  RISKY.test(text.normalize('NFC').replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2').replace(/[\s_-]+/g, ' '));
