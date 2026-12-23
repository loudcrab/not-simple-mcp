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

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'APPROVAL_QUEUE_UPDATED') refresh();
  // We bring the window under the pointer: the second half of a double click must not answer. A person who comes to it by themselves answers at once.
  if (msg?.type === 'APPROVAL_WINDOW_RAISED') globalThis.NsmUiParts.guard.changed();
});
globalThis.NsmI18n.init(refresh);
setInterval(refresh, 1600);
