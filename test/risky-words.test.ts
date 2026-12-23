// The words of a button that make the agent ask first, in the languages of the interface.
import assert from 'node:assert/strict';
import test from 'node:test';
import { isDangerous } from '../extension-src/background/security/risky-words.ts';

const asks: Record<string, string[]> = {
  en: [
    'Pay', 'Payment', 'Proceed to payment', 'Request payout', 'Buy now', 'Submit order', 'Book now', 'Donate', 'Send', 'Resend', 'Reply', 'Post', 'Post comment', 'Delete', 'Move to trash', 'Erase', 'Reset',
    'Publish', 'Unpublish', 'Redeploy', 'Republish', 'Sign', 'Sign document', 'Accept offer', 'Subscribe', 'Unsubscribe', 'Cancel subscription', 'Cancel my subscription', 'Terminate', 'Close account', 'Close my account', 'Transfer', 'Withdraw',
  ],
  ru: [
    'Оплатить', 'Оплата', 'К оплате', 'Перейти к оплате', 'Купить', 'Заказать', 'Оформить заказ', 'Забронировать', 'Отправить', 'Ответить', 'Удалить', 'Стереть', 'Очистить', 'Опубликовать', 'Подписать', 'Подписаться',
    'Отменить подписку', 'Отписаться', 'Перевод', 'Перевести', 'Перевод на карту',
  ],
  de: ['Bezahlen', 'Jetzt zahlen', 'Jetzt kaufen', 'Zahlungspflichtig bestellen', 'Senden', 'Absenden', 'Konto löschen', 'Veröffentlichen', 'Unterschreiben', 'Abo kündigen', 'Überweisen'],
  es: ['Pagar', 'Comprar', 'Realizar pedido', 'Enviar', 'Eliminar', 'Borrar todo', 'Publicar', 'Firmar', 'Cancelar suscripción', 'Cancelar la suscripción', 'Transferir'],
  'es-419': ['Pagar ahora', 'Comprar ahora', 'Hacer pedido', 'Enviar mensaje', 'Eliminar cuenta', 'Publicar', 'Firmar', 'Cancelar mi suscripción', 'Transferir dinero'],
  fr: ['Payer', 'Acheter', 'Commander', 'Passer la commande', 'Envoyer', 'Supprimer', 'Publier', 'Signer', "Annuler l'abonnement", 'Annuler l’abonnement', 'Résilier', 'Transférer'],
  it: ['Paga', 'Paga ora', 'Acquista', 'Invia ordine', 'Ordina ora', 'Invia', 'Elimina', 'Cancella tutto', 'Pubblica', 'Firma ora', 'Annulla abbonamento', "Annulla l'abbonamento", 'Trasferisci'],
  'pt-BR': ['Pagar', 'Comprar', 'Finalizar pedido', 'Enviar', 'Excluir', 'Apagar', 'Publicar', 'Assinar', 'Cancelar assinatura', 'Transferir'],
  id: ['Bayar', 'Beli sekarang', 'Pesan sekarang', 'Kirim', 'Hapus akun', 'Terbitkan', 'Publikasikan', 'Tanda tangani', 'Batalkan langganan', 'Berhenti berlangganan', 'Transfer'],
  hi: ['भुगतान करें', 'खरीदें', 'ख़रीदें', 'ऑर्डर करें', 'भेजें', 'संदेश भेजें', 'हटाएं', 'हटाएँ', 'मिटाएँ', 'प्रकाशित करें', 'हस्ताक्षर करें', 'सदस्यता रद्द करें', 'ट्रांसफ़र करें'],
  ja: ['支払う', '支払いを確定', '購入', '購入する', '今すぐ購入', '注文を確定する', '送信', 'メッセージを送信', '送る', '削除', 'アカウントを削除する', '公開', '公開する', '署名する', '解約する', '定期購入を解約', '送金', '振り込む'],
  ko: ['결제', '결제하기', '구매하기', '바로 구매', '주문하기', '보내기', '메시지 전송', '삭제', '계정 삭제하기', '게시하기', '서명하기', '구독 취소', '구독 해지', '송금', '이체하기'],
};

const ordinary: Record<string, string[]> = {
  en: [
    'Cancel', 'Search', 'Next', 'Save draft', 'Add to cart', 'Sign in', 'Sign up', 'Sign out', 'Sign in with Google', 'Reset zoom', 'Reset filters', 'View post', 'Next post', 'New post', 'Postpone', 'Poster', 'Replies', 'Subscribers', 'Subscriptions',
    'Signal', 'Design', 'Book', 'Close', 'Account', 'Accept cookies', 'Payload', 'Resender', 'Terminal',
  ],
  ru: ['Отмена', 'Найти', 'Далее', 'Сохранить', 'Войти', 'В корзину', 'Подписки', 'Подпись', 'Ответы', 'Заказы', 'Мои заказы', 'Перевод страницы', 'Перевод с английского', 'Очистить фильтры', 'Очистить поиск', 'Переводчик'],
  de: ['Abbrechen', 'Suchen', 'Weiter', 'Speichern', 'Anmelden', 'Abmelden', 'In den Warenkorb', 'Weiter einkaufen', 'Meine Bestellungen', 'Firma', 'Zahlen und Fakten', 'Öffentlich', 'Sender', 'Sortieren'],
  es: ['Cancelar', 'Buscar', 'Siguiente', 'Guardar', 'Iniciar sesión', 'Cerrar sesión', 'Añadir al carrito', 'Mis pedidos', 'Envíos', 'Seguir comprando', 'Público', 'Ordenar por'],
  'es-419': ['Cancelar', 'Buscar', 'Continuar', 'Guardar', 'Iniciar sesión', 'Agregar al carrito', 'Ver pedidos', 'Métodos de envío', 'Publicaciones', 'Ordenar por'],
  fr: ['Annuler', 'Rechercher', 'Suivant', 'Enregistrer', 'Se connecter', 'Ajouter au panier', 'Mes commandes', 'Trier par', 'Public', 'Abonnements', 'Continuer mes achats', 'Signaler'],
  it: ['Annulla', 'Cerca', 'Avanti', 'Salva', 'Accedi', 'Esci', 'Aggiungi al carrello', 'I miei ordini', 'Ordina per prezzo', 'Pubblico', 'Abbonamenti', 'Pagamenti', 'Pagina successiva'],
  'pt-BR': ['Cancelar', 'Buscar', 'Próximo', 'Salvar', 'Entrar', 'Sair', 'Adicionar ao carrinho', 'Meus pedidos', 'Público', 'Assinaturas', 'Ordenar por', 'Continuar comprando'],
  id: ['Batal', 'Cari', 'Berikutnya', 'Simpan', 'Masuk', 'Keluar', 'Tambah ke keranjang', 'Pesan', 'Pesanan saya', 'Pengiriman', 'Pembayaran', 'Urutkan'],
  hi: ['रद्द करें', 'खोजें', 'आगे', 'सहेजें', 'लॉग इन करें', 'कार्ट में जोड़ें', 'मेरे ऑर्डर', 'सदस्यता', 'क्रम से लगाएं', 'बंद करें'],
  ja: ['キャンセル', '検索', '次へ', '保存', 'ログイン', 'カートに入れる', '注文履歴', '購入履歴', 'お支払い方法', '送信者', '送信済み', '公開日', '非公開', '限定公開', '並べ替え'],
  ko: ['취소', '검색', '다음', '저장', '로그인', '장바구니에 담기', '주문 내역', '결제 수단', '구매 내역', '게시판', '게시물', '삭제된 항목', '보낸 메일함', '정렬'],
};

const locales = ['en', 'ru', 'de', 'es', 'es-419', 'fr', 'it', 'pt-BR', 'id', 'hi', 'ja', 'ko'];

for (const lang of locales) {
  test(`${lang}: a button that pays, sends, deletes or signs asks, an ordinary one does not`, () => {
    assert.deepEqual(asks[lang].filter((label) => !isDangerous(label)), [], 'these have to ask');
    assert.deepEqual(ordinary[lang].filter(isDangerous), [], 'these must not');
  });
}

test('letters that are written in two parts count the same', () => {
  assert.ok(isDangerous('Konto löschen'.normalize('NFD')));
  assert.ok(isDangerous('Transférer'.normalize('NFD')));
});
