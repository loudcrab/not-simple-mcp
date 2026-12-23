import { ask, byId, getState, t } from './shared/ui-client.ts';

async function refresh() {
  const state = await getState();
  if (!state) return;
  // The service worker closes the window itself, unless it was restarted in between.
  if (state.pendingApprovals.length === 0) window.close();
  globalThis.NsmUiParts.renderApprovals(byId('approvals'), state.pendingApprovals, t, async (requestId, decision) => {
    await ask({ type: 'UI_RESOLVE_APPROVAL', requestId, decision });
    await refresh();
  });
}

// "Show the question" brings this window under the pointer: the second half of a double click must not answer.
window.addEventListener('focus', () => globalThis.NsmUiParts.guard.changed());
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'APPROVAL_QUEUE_UPDATED') refresh();
});
globalThis.NsmI18n.init(refresh);
setInterval(refresh, 1600);
