// Opened once, after the first installation or, with `?updated`, after an update from a version that knew no pairing.
import { mountSetupCard, showHealth } from './shared/setup-card.ts';
import { byId, getState, wireLanguageSwitch } from './shared/ui-client.ts';

const updateSetupCard = mountSetupCard(byId('setup-card'));

async function refresh() {
  const state = await getState();
  if (!state) return;
  showHealth('w-status', 'w-status-text', state.bridge);
  updateSetupCard(state);
  const isConnected = state.bridge.health === 'connected';
  byId('w-updated').hidden = isConnected || location.search !== '?updated';
  byId('w-done').hidden = !isConnected;
}

wireLanguageSwitch(refresh);
byId('w-options').addEventListener('click', () => chrome.runtime.openOptionsPage());

(async () => {
  await globalThis.NsmI18n.init(refresh);
  setInterval(refresh, 1600);
})();
