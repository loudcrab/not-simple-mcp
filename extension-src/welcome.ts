// Opened once, after the first installation.
import { mountSetupCard, showHealth } from './shared/setup-card.ts';
import { byId, getState, wireLanguageSwitch } from './shared/ui-client.ts';

const updateSetupCard = mountSetupCard(byId('setup-card'));

async function refresh() {
  const state = await getState();
  if (!state) return;
  showHealth('w-status', 'w-status-text', state.bridge);
  updateSetupCard(state);
  byId('w-done').hidden = state.bridge.health !== 'connected';
}

wireLanguageSwitch(refresh);
byId('w-options').addEventListener('click', () => chrome.runtime.openOptionsPage());

(async () => {
  await globalThis.NsmI18n.init(refresh);
  setInterval(refresh, 1600);
})();
