// A field that asks for a secret is hidden, a field that only speaks of one is not. In every language of the interface.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Approval } from '../extension-src/background/security/approvals.ts';
import { SecurityManager } from '../extension-src/background/security-manager.ts';
import { type BrowserOptions, openBrowser } from './browser.ts';
import { type Injection, openPage } from './page.ts';
import * as tables from './secret-tables.ts';
import { openBrowser as openSites } from './sites.ts';

const LABELS: Record<string, { secret: string[]; ordinary: string[] }> = {
  en: {
    secret: [
      ...['Mnemonic', 'Mnemonic phrase', '6-digit code', 'Enter the 6-digit code', 'Enter the code we sent you', 'Card verification value', 'CVN', 'Answer to your security question', 'Memorable word', 'Secret word', 'Passkey'],
      ...['Secret Recovery Phrase', 'CVV2', 'Access token', 'Password (min. 8 characters)', 'Choose a password', 'Your PIN', 'Enter your PIN code', 'Card number', 'Email verification code', 'Email code', '2FA', 'Connection string', 'Seed words'],
      ...['Password (required)', 'API key (required)', 'API key (optional)', 'Enter your password to sign in', 'Enter the code to log in', 'Enter the verification code sent to your email address', 'Verification code (expires in 10 minutes)', 'Password for your email'],
      ...['Password for the user name', 'Enter code from authenticator', 'Enter code to verify', 'What is your PIN?', 'Library card PIN', 'ID card PIN', 'Booking confirmation password', 'Number to pay by card: card number'],
    ],
    ordinary: [
      ...['PIN code', 'Pincode', 'PIN Code *', 'PIN code (required)', 'Postal PIN code', 'Max tokens', 'Max tokens (required)', 'Maximum output tokens', 'Tokens per minute', 'Token ID', 'Token contract', 'Token contract address', 'Number of tokens to swap'],
      ...['Email for password reset', 'Enter your email to reset your password', 'Password reset email', 'Enter your phone number to receive a verification code', 'Username or email for the password reset', 'Booking confirmation code', 'Order confirmation code'],
      ...['Password length', 'Password hint', 'Password hint (optional)', 'Password expires after (days)', 'Token lifetime, hours', 'Session title', 'Pass type', 'Loyalty card number', 'Library card number', 'ID card number', 'Promo code', 'Postal code', 'Secret Santa budget', 'Keyword', 'Primary key', 'Security question', 'Username or email', 'Pin a note'],
      ...['How many tokens?', 'Tokens used', 'Context tokens', 'Token budget', 'How often do you change your password?', 'Do you reuse passwords?', 'Password manager', 'Type of token'],
    ],
  },
  ru: {
    secret: [
      ...['Секретное слово', 'Ответ на секретный вопрос', 'Сид-фраза', 'Мнемоническая фраза', 'Фраза восстановления', 'Фраза для восстановления кошелька', 'Код из 6 цифр', '6-значный код', 'Код с обратной стороны карты', 'Кодовая фраза', 'Придумайте пароль', 'ПИН', 'ПИН-код', 'Код из СМС'],
      ...['Код CVV', 'Номер карты', 'Ключ API', 'Email код подтверждения', 'Код из письма', 'Пароль (обязательно)', 'Пароль (минимум 8 символов)', 'Пароль от почты'],
      ...['Введите код из email', 'Код, который мы отправили в СМС', 'Номер карты клиента', 'На ваш адрес отправлен код подтверждения', 'ПИН карты лояльности'],
    ],
    ordinary: [
      ...['Длина пароля', 'Минимальная длина пароля', 'Срок действия пароля, дней', 'Подсказка к паролю', 'Количество токенов', 'Максимум токенов', 'Адрес токена', 'Email для восстановления пароля', 'Введите email, чтобы сбросить пароль'],
      ...['Номер телефона для кода подтверждения', 'Телефон, на который придёт код из СМС', 'Код подтверждения бронирования', 'Номер бонусной карты', 'Номер карты лояльности', 'Двузначный код страны', 'Почтовый индекс', 'Кодовое название', 'Секретарь', 'Промокод', 'Номер телефона', 'Код товара', 'Сколько токенов купить'],
    ],
  },
  de: {
    secret: [
      ...['Geheimzahl', 'TAN', 'mTAN', 'SMS-TAN', 'TAN eingeben', '6-stelliger Code', 'Code aus der SMS', 'Prüfziffer', 'Geheimwort', 'Antwort auf die Sicherheitsfrage', 'Kennwort', 'Einmalpasswort', 'Kartenprüfnummer', 'Kreditkartennummer', 'Zugangscode', 'Wiederherstellungsphrase'],
      ...['Passwort (mind. 8 Zeichen)', 'E-Mail-Passwort', 'Code, den wir Ihnen gesendet haben', 'Wie lautet Ihr Passwort?', 'Kundenkarten-PIN', 'Max. 6 Zeichen: Zugangscode'],
    ],
    ordinary: [
      ...['Passworthinweis', 'Passwort-Hinweis', 'Passwortlänge', 'Länge des Passworts', 'Token-Limit', 'Maximale Tokens', 'Anzahl der Tokens', 'E-Mail zum Zurücksetzen des Passworts', 'E-Mail für das neue Passwort', 'Buchungsbestätigungscode', 'Kundenkartennummer'],
      ...['Postleitzahl', 'Gutscheincode', 'Schlüsselwort', 'Kartentyp', 'Wie viele Tokens?'],
    ],
  },
  es: {
    secret: [
      ...['Clave', 'Clave *', 'Clave (obligatoria)', 'Código de 6 dígitos', 'Palabra secreta', 'Frase de recuperación', 'Frase semilla', 'Respuesta a la pregunta de seguridad', 'Contraseña', 'Contraseña (mínimo 8 caracteres)', 'Código de seguridad', 'Número de tarjeta', 'Código CVV', 'Clave de acceso', 'Código enviado por SMS'],
      ...['Contraseña del correo', 'Introduce el código que te enviamos al correo', '¿Cuál es tu contraseña?', 'PIN de la tarjeta de fidelidad'],
    ],
    ordinary: [
      ...['Longitud de la contraseña', 'Longitud máxima de la contraseña', 'Pista de la contraseña', 'Número de tokens', 'Máximo de tokens', 'Correo para recuperar la contraseña', 'Introduce tu correo para restablecer la contraseña', 'Código de confirmación de la reserva'],
      ...['Número de tarjeta de fidelidad', '¿Qué tan fácil fue?', 'Código postal', 'Código postal de 5 dígitos', 'Palabra clave', 'Código promocional', 'Clave de producto', 'Tipo de tarjeta'],
    ],
  },
  fr: {
    secret: [
      ...['Code confidentiel', 'Code à 6 chiffres', 'Phrase de récupération', 'Réponse secrète', 'Réponse à la question de sécurité', 'Mot secret', 'Mot de passe', 'Mot de passe (8 caractères minimum)', 'Code reçu par SMS', 'Numéro de carte', 'Cryptogramme visuel', "Clé d'API", 'Code que nous vous avons envoyé', "E-mail ou code d'accès"],
    ],
    ordinary: [
      ...['Longueur du mot de passe', 'Longueur maximale du mot de passe', 'Indice du mot de passe', 'Nombre maximal de tokens', 'E-mail pour réinitialiser le mot de passe', 'Saisissez votre adresse e-mail pour recevoir un code de vérification', 'Code de confirmation de réservation'],
      ...['Numéro de carte de fidélité', "Numéro de carte d'identité", 'Code postal', 'Code postal à 5 chiffres', 'Mot-clé', 'Code promo', 'Type de carte'],
    ],
  },
  it: {
    secret: [
      ...['Codice a 6 cifre', 'Codice di controllo', 'Parola chiave segreta', 'Parola segreta', 'Frase di recupero', 'Risposta segreta', 'Risposta alla domanda di sicurezza', 'Codice OTP', 'Codice di sicurezza', 'Numero della carta', 'Chiave API', 'Password (obbligatoria)', 'Codice che ti abbiamo inviato'],
    ],
    ordinary: [
      ...['Lunghezza della password', 'Lunghezza minima della password', 'Suggerimento per la password', 'Numero massimo di token', 'Email per reimpostare la password', 'Inserisci la tua email per reimpostare la password', 'Codice di conferma della prenotazione', 'Numero della carta fedeltà'],
      ...["Numero della carta d'identità", 'Codice fiscale', 'Codice postale', 'Parola chiave', 'Tipo di carta'],
    ],
  },
  'pt-BR': {
    secret: ['Palavra-passe', 'Código de 6 dígitos', 'Palavra secreta', 'Frase de recuperação', 'Resposta secreta', 'Resposta à pergunta de segurança', 'Senha do cartão', 'Senha (mínimo de 8 caracteres)', 'Código de segurança', 'Número do cartão', 'Chave de API', 'Código que enviamos para você'],
    ordinary: [
      ...['Comprimento da senha', 'Tamanho mínimo da senha', 'Dica da senha', 'Número máximo de tokens', 'E-mail para redefinir a senha', 'Digite seu e-mail para redefinir a senha', 'Código de confirmação da reserva', 'Número do cartão de fidelidade'],
      ...['Código postal', 'Palavra-chave', 'Cupom', 'Tipo de cartão', 'Resenha'],
    ],
  },
  id: {
    secret: ['Kode 6 digit', 'Frasa pemulihan', 'Kata rahasia', 'Jawaban rahasia', 'Jawaban pertanyaan keamanan', 'Kata sandi', 'Kata sandi (minimal 8 karakter)', 'Kode OTP', 'Nomor kartu', 'Kode verifikasi', 'Kunci API', 'Kode yang kami kirim', 'PIN kartu anggota'],
    ordinary: [
      ...['Panjang kata sandi', 'Petunjuk kata sandi', 'Jumlah token', 'Alamat token', 'Maksimum token', 'Email untuk mengatur ulang kata sandi', 'Masukkan email Anda untuk mengatur ulang kata sandi', 'Kode konfirmasi pemesanan', 'Nomor kartu anggota', 'Kode pos', 'Kata kunci', 'Kode promo'],
    ],
  },
  hi: {
    secret: ['सीवीवी', 'सीवीसी', 'गुप्त कोड', 'गुप्त शब्द', '6 अंकों का कोड', 'कार्ड सत्यापन मान', 'रिकवरी वाक्यांश', 'सुरक्षा प्रश्न का उत्तर', 'पिन', 'एटीएम पिन', 'पासवर्ड', 'पासवर्ड (आवश्यक)', 'ओटीपी', 'कार्ड नंबर', 'सत्यापन कोड', 'ईमेल पर भेजा गया सत्यापन कोड', 'ईमेल पर भेजा गया कोड', 'सदस्यता कार्ड पिन'],
    ordinary: ['पिन कोड', 'पिनकोड', 'पासवर्ड की लंबाई', 'पासवर्ड संकेत', 'टोकन की संख्या', 'टोकन पता', 'अधिकतम टोकन', 'पासवर्ड रीसेट के लिए ईमेल', 'पासवर्ड रीसेट करने के लिए अपना ईमेल दर्ज करें', 'बुकिंग पुष्टि कोड', 'सदस्यता कार्ड नंबर', 'पोस्टल कोड', 'प्रोमो कोड'],
  },
  ja: {
    secret: ['合言葉', 'セキュリティ番号', '秘密の質問の答え', '6桁のコード', 'リカバリーフレーズ', 'シードフレーズ', 'パスワード', 'パスワード（8文字以上）', 'パスワード（必須）', '暗証番号', 'カード番号', '認証コード', 'メール認証コード', 'メールに届いた認証コード', 'メールアドレスに送信されたコード', '会員カードの暗証番号'],
    ordinary: ['パスワードの長さ', 'パスワードのヒント', '最大トークン数', 'トークン名', 'パスワード再設定用メールアドレス', 'パスワード再設定用のメールアドレスを入力してください', '予約確認コード', '会員カード番号', '7桁の郵便番号', '郵便番号', 'キーワード', 'クーポンコード', 'アクセスキーワード'],
  },
  ko: {
    secret: ['6자리 코드', '복구 구문', '시드 문구', '니모닉', '보안 질문 답변', '비밀번호', '비밀번호 (필수)', '비밀번호 (8자 이상)', '인증번호', '카드 번호', '카드번호', 'API 키', '이메일 인증번호', '이메일로 받은 인증 코드', '이메일로 전송된 코드', '멤버십 카드 비밀번호'],
    ordinary: ['비밀번호 길이', '비밀번호 힌트', '최대 토큰 수', '토큰 이름', '비밀번호 재설정 이메일', '비밀번호를 재설정할 이메일을 입력하세요', '예약 확인 코드', '멤버십 카드 번호', '우편번호', '키워드', '쿠폰 코드', '암호화 방식'],
  },
};
const NAMES = {
  secret: [
    ...['mnemonic', 'seedPhrase', 'seed_words', 'creds', 'code_verifier', 'codeVerifier', 'connectionString', 'connection_string', 'passkey', 'pw', 'user_pw', 'pswd', 'passw', 'cvn', '2fa', 'verify2fa', '2faCode', 'two_factor_code', 'ccnum', 'auth_code', 'sms_code', 'smscode'],
    ...['verificationCode', 'confirmation_code', 'otpCode', 'mfaCode', 'totp_secret', 'x-auth-key', 'apiSecretKey', 'refreshJwt', 'bearerToken', 'privateKeyPem', 'AWS_SECRET_ACCESS_KEY', 'authToken', 'sessionKey', 'contrasena', 'senha', 'motdepasse', 'kennwort', 'parol', 'sandi', 'refresh_tokens'],
  ],
  ordinary: [
    ...['pincode', 'pin_title', 'pinMode', 'tokenId', 'token_ids', 'token_standard', 'tokensPerMinute', 'max_tokens', 'maxTokens', 'max_output_tokens', 'prompt_tokens_details', 'designTokens', 'theme_tokens', 'colorTokens', 'secretRef', 'passwordRules', 'password_reset_email', 'passwordChangedOn', 'authMethod'],
    ...['authProvider', 'cookiePolicy', 'sessionTitle', 'keyPath', 'cardType', 'cardLast4', 'codeName', 'passRate', 'signatureText', 'otherPassengers', 'tokenizerVersion', 'securityLevel', 'loyaltyCardNumber', 'bookingConfirmationCode', 'a2fast', 'fa'],
  ],
};

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
/** Which of these labels hide the value of a field. */
async function hiddenLabels(labels: string[], attributes = '') {
  const env = openSites({ sites: () => labels.map((label, i) => `<label for="f${i}">${escape(label)}</label><input id="f${i}" value="vv${i}vv" ${attributes}>`).join('') });
  const tabId = await env.openTab('https://shop.example/');
  const { pageContent } = await env.call<{ pageContent: string }>('read_page', { tabId, filter: 'interactive', max_chars: 200_000 });
  return labels.filter((_, i) => !pageContent.includes(`vv${i}vv`));
}

const NONE = { secret: [], ordinary: [] };
for (const language of Object.keys(tables.LABELS)) {
  const [secret, ordinary] = (['secret', 'ordinary'] as const).map((kind) => [...new Set([...(LABELS[language] ?? NONE)[kind], ...tables.LABELS[language][kind]])]);
  test(`${language}: a label that asks for a secret hides the value, a label that speaks of one does not`, async () => {
    const hidden = await hiddenLabels([...secret, ...ordinary]);
    assert.deepEqual({ secretShown: secret.filter((label) => !hidden.includes(label)), ordinaryHidden: ordinary.filter((label) => hidden.includes(label)) }, { secretShown: [], ordinaryHidden: [] });
  });
}

test('names in code: a secret is hidden, what is said about one is not', async () => {
  const [secret, ordinary] = (['secret', 'ordinary'] as const).map((kind) => [...new Set([...NAMES[kind], ...tables.NAMES[kind]])]);
  const names = [...secret, ...ordinary];
  const value = Object.fromEntries(names.map((name, i) => [name, `vv${i}vv`]));
  const env = openSites({ sites: () => '', debug: (method) => (method === 'Runtime.evaluate' ? { result: { type: 'object', value } } : {}) });
  const { result } = await env.call<{ result: Record<string, string> }>('javascript_tool', { tabId: await env.openTab('https://shop.example/'), text: 'x' });
  const isHidden = (name: string) => result[name] === '[REDACTED]';
  assert.deepEqual({ secretShown: secret.filter((name) => !isHidden(name)), ordinaryHidden: ordinary.filter(isHidden) }, { secretShown: [], ordinaryHidden: [] });
});

const isHidden = (html: string) => openPage(html).run(() => [...document.querySelectorAll('input, textarea')].map((el) => window.__nsmIsSensitive!(el)).join()).split(',').map((word) => word === 'true');

test('whole forms: every secret is hidden and no ordinary field is', () => {
  for (const [form, html] of Object.entries(tables.FORMS)) {
    const kinds = [...html.matchAll(/ data-k="(\w)"/g)].map(([, kind]) => kind);
    const hidden = isHidden(html);
    assert.equal(hidden.length, kinds.length, form);
    assert.deepEqual(kinds.map((kind, i) => (kind === 'x' ? 'x' : hidden[i] ? 's' : 'o')), kinds, form);
  }
});

const FIELDS = {
  secret: [
    ...['<input type="number" aria-label="PIN (min. 4 digits)">', '<input type="number" aria-label="Enter the 6-digit code, expires in 10 minutes">', '<input type="number" aria-label="Token">', '<input type="number" aria-label="ПИН-код (4 цифры)">'],
    // A label that says nothing, or a placeholder that asks.
    ...['<input placeholder="My API key">', '<label>* <input placeholder="My API key"></label>', '<label>Code <input placeholder="6-digit code"></label>', '<label>Sign in <input placeholder="Enter your password"></label>', '<label>Payment <input placeholder="Credit card number"></label>'],
    // "Code" alone does not say which one, and a placeholder that holds the words of the label says the same and more.
    ...['Code from SMS', 'Personal access token', 'Your one-time passcode here'].map((hint) => `<label>Code <input placeholder="${hint}"></label>`),
    ...['<label>Код <input placeholder="Код из СМС"></label>', '<label>Código <input placeholder="Código enviado por SMS"></label>', '<label>Codice <input placeholder="Codice ricevuto via SMS"></label>', '<label>Kode <input placeholder="6 digit kode OTP"></label>'],
    ...['<label>कोड <input placeholder="6 अंकों का सत्यापन कोड"></label>', '<label>コード <input placeholder="SMSで届いた認証コード"></label>', '<label>코드 <input placeholder="문자로 받은 인증번호 6자리"></label>', '<label>Key <input placeholder="Production API key"></label>'],
    ...['<label>확인 <input placeholder="인증번호 6자리를 꼭 입력하세요"></label>', '<label>पुष्टि <input placeholder="6 अंकों का सत्यापन कोड दर्ज करें"></label>', '<label>確認 <input placeholder="SMS の 認証コードを入力"></label>', '<label>PIN <input name="pinCode"></label>', '<label>City <input name="pinCode"></label>', '<label>Pincode <input name="atm_pin"></label>'],
    ...['<label>Login / Card number <input></label>', '<label>Token (never share it) <input></label>', '<input name="session_token">', '<input name="PHPSESSID">'],
  ],
  ordinary: [
    ...['<input type="number" aria-label="Token rotation (days)">', '<input type="number" aria-label="Менять пароль, дней">', '<input type="date" aria-label="Token valid until">', '<input type="time" aria-label="Send the password at">', '<input type="month" aria-label="Card number expiry">'],
    ...['<label>Key name <input placeholder="Production API key"></label>', '<label>Token name <input placeholder="My deploy token"></label>', '<label>Coupon <input placeholder="Code from the newsletter"></label>', '<label>Название <input placeholder="Пароль от роутера"></label>'],
    ...['<label>Pincode <input name="pinCode" placeholder="6-digit pincode"></label>', '<label>Code <input placeholder="Code of the country"></label>', '<label>Code <input placeholder="Postal code"></label>'],
    ...['<label>Key name <input placeholder="My API key"></label>', '<label>Subject <input placeholder="Cannot reset password"></label>', '<label>Pincode <input placeholder="6 digits [0-9] PIN code"></label>'],
    ...['<input name="ssid">', '<input name="session">', '<input name="sid">', '<input name="sig">', '<input name="cookies">', '<label>Never enter your password here <input></label>'],
  ],
};
test('the kind of a field, its placeholder and its name count together with the label', () => {
  assert.deepEqual({ secretShown: FIELDS.secret.filter((html) => !isHidden(html)[0]), ordinaryHidden: FIELDS.ordinary.filter((html) => isHidden(html)[0]) }, { secretShown: [], ordinaryHidden: [] });
});

const l = (text: string) => text.split('|');
const CARDS = {
  secret: [
    ...l('Virtual card number|Physical card number|Current card number|Santander card number|Fuel card number|Card number of the recipient|Virtuelle Kartennummer|Sparkassen-Kartennummer|EC-Karten-Nummer|Firmenkarten-Nr.|Numéro de carte virtuelle|Numéro de carte entreprise|N° de carte prépayée'),
    ...l('Número de tarjeta física|Número de tarjeta del cliente|Número de tarjeta Carnet|Numero carta Postepay|Numero carta aziendale|Número do cartão virtual|Número do cartão Elo|Nomor kartu virtual|Nomor kartu BCA|Номер карты Сбера|Номер виртуальной карты|Номер карты для перевода|Номер зарплатной карты'),
    ...l('वर्चुअल कार्ड नंबर|एसबीआई कार्ड नंबर|仮想カード番号|ご利用カード番号|三井住友カード番号|가상 카드 번호|신한카드 번호|법인카드번호'),
  ],
  ordinary: [
    ...l('Loyalty card number|Store card number|Discount card number|Bus card number|Points card no.|Kundenkarten-Nr.|Rabattkartennummer|SIM-Kartennummer|Numéro de carte étudiant|Numéro de carte client|Numéro de carte SIM|Número de tarjeta de descuento|Número de tarjeta de transporte|Número de tarjeta de la tienda'),
    ...l("Numero carta socio|Numero carta d'identità|Número do cartão de desconto|Número do cartão do SUS|Nomor kartu diskon|Nomor kartu perpustakaan|Номер карты магазина|Номер карты студента|Номер транспортной карты|Номер SIM-карты|Номер миграционной карты"),
    ...l('मेंबरशिप कार्ड नंबर|सिम कार्ड नंबर|図書館カード番号|SIMカード番号|学生カード番号|할인카드 번호|유심카드 번호|学生カード番号'),
  ],
};
test('the number of a card is a secret with any word beside it, unless the word says that nobody pays with this card', async () => {
  const hidden = await hiddenLabels([...CARDS.secret, ...CARDS.ordinary]);
  assert.deepEqual({ secretShown: CARDS.secret.filter((label) => !hidden.includes(label)), ordinaryHidden: CARDS.ordinary.filter((label) => hidden.includes(label)) }, { secretShown: [], ordinaryHidden: [] });
});

const PARTS = {
  secret: [
    ...l('Code (sent to your phone)|Code – from the SMS|Код (из СМС)|Код – из СМС|Code (aus der SMS)|Código (enviado por SMS)|Code (reçu par SMS)|Codice (ricevuto via SMS)|Kode (dari SMS)|Card (number)'),
    ...l('Verification code. Expires in 10 minutes|Код из СМС. Истекает через 2 минуты|Код из СМС, действует 5 минут|Bestätigungscode, läuft in 5 Minuten ab|Bestätigungscode, gültig für 5 Minuten|Código de verificación, expira en 10 minutos|Código SMS, caduca en 5 minutos|Código de verificação. Vence em 5 minutos|Codice di verifica, scade tra 5 minuti|Code de vérification, valide 10 minutes'),
    ...l('PINを入力|新しいPIN|OTPコード|CVCを入力|PIN을 입력하세요|OTP번호|CVC번호|PINकोड|OTPकोड'),
    ...l('Stream key|Ключ трансляции|Streamschlüssel|Clave de transmisión|Chave de transmissão|Clé de stream|Chiave dello stream|Kunci streaming|स्ट्रीम कुंजी|ストリームキー|스트림 키|ネットワークキー|패스코드|비공개 키|접근 키|वेरिफ़िकेशन कोड|सिक्योरिटी कोड'),
  ],
  ordinary: l('Context size (tokens)|Phone (we send you a code)|Name (as on the card)|Country (code)|Token lifetime, valid from|Name this passkey|Nome no cartão de crédito|JANコード|IFSCकोड|QR코드|Stream name|Название трансляции'),
};
test('a label is read in parts and as a whole: brackets, a dash, how long a code is good for, a Latin word joined to other letters', async () => {
  const hidden = await hiddenLabels([...PARTS.secret, ...PARTS.ordinary]);
  assert.deepEqual({ secretShown: PARTS.secret.filter((label) => !hidden.includes(label)), ordinaryHidden: PARTS.ordinary.filter((label) => hidden.includes(label)) }, { secretShown: [], ordinaryHidden: [] });
});

test('six boxes for one code are secret when the first one is', () => {
  const boxes = (first: string) => isHidden(`<form><input name="city" maxlength="20">${first}${'<input maxlength="1" type="tel">'.repeat(5)}</form><input maxlength="1">`);
  assert.deepEqual(boxes('<input maxlength="1" aria-label="Verification code, digit 1">'), [false, ...Array(6).fill(true), false]);
  assert.deepEqual(boxes('<input maxlength="1" aria-label="Middle initial">'), Array(8).fill(false));
  assert.deepEqual(isHidden(`<form>${'<input maxlength="1" aria-label="Verification code">'.repeat(6)}</form><form><label>Middle initial <input maxlength="1"></label></form>`), [...Array(6).fill(true), false]);
});

/** Whether an agent sees this text in the page. */
const seesIn = async (site: ReturnType<typeof openBrowser>, text: string) => JSON.stringify(await site.call('read_page', { filter: 'all' })).includes(text);

test('a password field is remembered by its name and id: under another id it is another field', async () => {
  const site = openBrowser('<input id="pw" type="password">');
  await seesIn(site, '');
  const field = site.document.querySelector('input') as HTMLInputElement;
  Object.assign(field, { type: 'text', value: 'Riga' });
  assert.equal(await seesIn(site, 'Riga'), false);
  field.id = 'city';
  assert.equal(await seesIn(site, 'Riga'), true);
});

test('on a page without our script the tool that brings it remembers the password fields too', async () => {
  const site = openBrowser('<button id="go">Go</button><input id="a1" type="password">');
  const { scripting } = site.chrome as unknown as { scripting: { executeScript: (injection: Partial<Injection>) => Promise<unknown> } };
  const { executeScript } = scripting;
  let isThere = false;
  scripting.executeScript = async (injection) => {
    isThere ||= Boolean(injection.files?.includes('content/accessibility-tree.js'));
    return !isThere && injection.func?.name === 'hasAccessibilityTree' ? [{ result: false }] : executeScript(injection);
  };
  await site.call('wait_for', { selector: '#go', timeoutMs: 500 });
  assert.ok(isThere);
  Object.assign(site.document.querySelector('input') as HTMLInputElement, { type: 'text', value: 'made-up-1' });
  assert.equal(await seesIn(site, 'made-up-1'), false);
});

test('a field for a mail, a name or an address holds no secret, whatever its label says', async () => {
  const labels = ['Password', 'Token', 'Password for your email', 'पिन', 'Card number'];
  assert.deepEqual(await hiddenLabels(labels), labels);
  assert.deepEqual(await hiddenLabels(labels, 'type="email"'), []);
  for (const words of ['email', 'username', 'name', 'cc-name', 'family-name', 'street-address', 'address-line2', 'address-level1', 'section-a shipping postal-code', 'country-name', 'tel-national', 'home tel', 'organization-title', 'username webauthn']) {
    assert.deepEqual(await hiddenLabels(labels, `autocomplete="${words}"`), [], words);
  }
  // The page can say both, and then the secret counts.
  for (const words of ['one-time-code', 'cc-number', 'off', 'on', 'nope']) assert.deepEqual(await hiddenLabels(labels, `autocomplete="${words}"`), labels, words);
  assert.deepEqual(await hiddenLabels(['City'], 'type="email" autocomplete="current-password"'), ['City']);
  assert.deepEqual(await hiddenLabels(['City'], 'autocomplete="email" name="access_token"'), ['City']);
  // In India the PIN code is a postal code.
  assert.deepEqual(await hiddenLabels(['City'], 'autocomplete="shipping postal-code" name="pin_code"'), []);
  assert.deepEqual(await hiddenLabels(['City'], 'name="pin_code"'), ['City']);
});

const FILLED: Record<string, string> = {
  'help with the sign-in': '<input type="email" name="f" placeholder="Enter your email to reset your password">',
  'an address in India': '<label>PIN code <input name="f" autocomplete="postal-code"></label>',
  'the limit of a model': '<label>Max tokens <input type="number" name="f"></label>',
  'a booking': '<label>Booking confirmation code <input name="f"></label>',
};
test('an agent fills ordinary fields on an allowed site without a question and reads them back', async () => {
  for (const [what, html] of Object.entries({ ...FILLED, 'a secret': '<label>Recovery phrase <input name="f"></label>' })) {
    const policy = new SecurityManager();
    const permissions: BrowserOptions['permissions'] = {
      loadSettings: policy.loadSettings.bind(policy),
      checkToolPermission: policy.checkToolPermission.bind(policy),
      checkSiteInTab: policy.checkSiteInTab.bind(policy),
      closedFor: policy.closedFor.bind(policy),
    };
    const { call } = openBrowser(html, { permissions });
    policy.own.allowedDomains = ['a.example'];
    const asked: Approval[] = [];
    policy.approvals.addSurface({ show: (approval) => (asked.push(approval), queueMicrotask(() => policy.approvals.answer(approval.requestId, 'allow_once'))), hide: () => {} });
    await call('form_input', { selector: '[name="f"]', value: '123456' });
    const { pageContent } = await call('read_page', {});
    assert.deepEqual([asked.length, pageContent.includes('[REDACTED]')], what === 'a secret' ? [1, true] : [0, false], what);
  }
});
