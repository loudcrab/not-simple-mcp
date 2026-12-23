import { fillProtectedField } from './page/protected-field.ts';
import { ask, byId, inputById, t } from './shared/ui-client.ts';

const requestId = new URLSearchParams(location.search).get('id') || '';
const field = inputById('value');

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

  byId('form').onsubmit = async (event) => {
    event.preventDefault();
    const value = field.value;
    field.value = '';
    // Straight into the page, bound to its document: in no message, no log and no storage.
    const [frame] = await chrome.scripting
      .executeScript({
        target: { tabId: form.tabId, documentIds: [form.documentId] },
        func: fillProtectedField,
        args: [form.ref, form.origin, value],
      })
      .catch(() => []);
    await ask({ type: 'UI_PROTECTED_INPUT_DONE', requestId, filled: frame?.result === true });
  };
}

inputById('show').addEventListener('change', () => {
  field.type = inputById('show').checked ? 'text' : 'password';
});
byId('cancel').addEventListener('click', () => window.close());
globalThis.NsmI18n.init().then(start);
