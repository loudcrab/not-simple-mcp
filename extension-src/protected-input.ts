import { fillProtectedField } from './page/protected-field.ts';
import { ask, byId, inputById, t } from './shared/ui-client.ts';

const requestId = new URLSearchParams(location.search).get('id') || '';
const field = inputById('value');
let watch: ReturnType<typeof setInterval> | undefined;

/** The agent waits no longer, and nobody but this window would tell the person. */
function showOver() {
  clearInterval(watch);
  field.value = '';
  byId('form').hidden = true;
  byId('over').hidden = false;
  byId('over-text').textContent = t('protected_over');
  // Not the button: the person may be typing, and the next key would close the window unread.
  byId('over-text').focus();
}

async function start() {
  const reply = await ask({ type: 'UI_GET_PROTECTED_INPUT', requestId }).catch(() => ({ form: null }));
  const form = 'form' in reply && reply.form;
  // Closed or answered in the meantime.
  if (!form) return window.close();
  const { origin, protocol, hostname } = new URL(form.origin);
  byId('text').textContent = t('protected_text', { agent: form.agentName });
  byId('site').textContent = origin;
  byId('label').textContent = form.label || t('protected_field');
  byId('insecure').hidden = protocol === 'https:' || /^(localhost|127\..*|\[::1\])$/.test(hostname);
  byId('form').hidden = false;
  field.focus();
  watch = setInterval(async () => {
    const now = await ask({ type: 'UI_GET_PROTECTED_INPUT', requestId }).catch(() => null);
    if (now && 'form' in now && !now.form && !field.disabled) showOver();
  }, 1000);

  byId('form').onsubmit = async (event) => {
    event.preventDefault();
    clearInterval(watch);
    const value = field.value;
    field.value = '';
    field.disabled = true;
    // Straight into the page, bound to its document: in no message, no log and no storage.
    const [frame] = await chrome.scripting
      .executeScript({
        target: { tabId: form.tabId, documentIds: [form.documentId] },
        func: fillProtectedField,
        args: [form.ref, form.origin, value],
      })
      .catch(() => []);
    const filled = frame?.result === true;
    await ask({ type: 'UI_PROTECTED_INPUT_DONE', requestId, filled });
    if (filled) window.close();
    else showOver();
  };
}

inputById('show').addEventListener('change', () => {
  field.type = inputById('show').checked ? 'text' : 'password';
});
for (const id of ['cancel', 'close']) byId(id).addEventListener('click', () => window.close());
globalThis.NsmI18n.init().then(start);
