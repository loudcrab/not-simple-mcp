import { byId, t } from './shared/ui-client.ts';

(async () => {
  await globalThis.NsmI18n.init();

  const content = byId('content');
  try {
    const params = new URLSearchParams(location.search);
    const gifId = params.get('id');
    const storageKey = gifId ? `nsmGif_${gifId}` : 'exportedGifData';

    const result = await chrome.storage.local.get<Record<string, { base64?: string; filename?: string } | undefined>>(storageKey);
    const data = result[storageKey];
    if (!data || !data.base64 || !data.filename) {
      throw new Error(t('gif_not_found'));
    }

    const byteCharacters = atob(data.base64);
    const byteNumbers = new Array<number>(byteCharacters.length);
    for (let i = 0; i < byteCharacters.length; i++) {
      byteNumbers[i] = byteCharacters.charCodeAt(i);
    }
    const byteArray = new Uint8Array(byteNumbers);
    const blob = new Blob([byteArray], { type: 'image/gif' });
    const blobUrl = URL.createObjectURL(blob);

    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = data.filename;

    const img = document.createElement('img');
    img.src = blobUrl;
    img.alt = data.filename;

    link.append(img);
    content.append(link);
    document.title = data.filename;

    await chrome.storage.local.remove(storageKey);
  } catch (error) {
    const errorDiv = document.createElement('div');
    errorDiv.className = 'error';
    errorDiv.textContent = error instanceof Error ? error.message : String(error);
    content.append(errorDiv);
  }
})();
