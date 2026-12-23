let creating: Promise<void> | null = null;

/** The hidden page that plays sounds and encodes GIF and WebM; it also keeps the service worker alive. */
export async function ensureOffscreenDocument() {
  if (!chrome.offscreen) return;
  const existing = await chrome.runtime
    .getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT' as chrome.runtime.ContextType] })
    .catch(() => []);
  if (existing.length > 0) return;

  creating ??= chrome.offscreen
    .createDocument({
      url: 'offscreen.html',
      reasons: ['AUDIO_PLAYBACK', 'BLOBS', 'WORKERS'] as chrome.offscreen.Reason[],
      justification:
        'Play Web Audio notification chimes, run GIF WebWorker canvas encoding, and encode WebM MediaRecorder screencasts',
    })
    .catch((e) => {
      console.debug('[Offscreen] createDocument info:', e);
    })
    .finally(() => {
      creating = null;
    });
  await creating;
}
