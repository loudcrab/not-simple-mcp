// Opened once, after the first installation or, with `?updated`, after an update from a version that knew no pairing.
import { mountSetupCard, showHealth } from './shared/setup-card.ts';
import { byId, getState, t, wireLanguageSwitch } from './shared/ui-client.ts';

const isUpdate = location.search === '?updated';
const updateSetupCard = mountSetupCard(byId('setup-card'));

async function refresh() {
  const state = await getState();
  if (!state) return;
  showHealth('w-status', 'w-status-text', state.bridge);
  updateSetupCard(state);
  // Its words lead to the text in that card.
  byId('w-updated').hidden = !isUpdate || byId('setup-card').hidden;
  byId('w-done').hidden = state.bridge.health !== 'connected';
  // An agent could make a schedule without a question before the update.
  const n = state.schedules.filter((schedule) => !schedule.paused).length;
  byId('w-schedules').hidden = !isUpdate || n === 0;
  byId('w-schedules-title').textContent = t('welcome_schedules_title', { n });
}

wireLanguageSwitch(refresh);
byId('w-options').addEventListener('click', () => chrome.runtime.openOptionsPage());

(async () => {
  await globalThis.NsmI18n.init(refresh);
  setInterval(refresh, 1600);
})();
