import type { UiApi } from '../background/ui-api.ts';
import type { UiMessage } from './messages.ts';

type Reply<T extends UiMessage['type']> = Awaited<ReturnType<UiApi[T]>> | { ok: false; error: string };
export type UiState = Awaited<ReturnType<UiApi['UI_GET_STATE']>>;

/** Asks the service worker; the reply type comes from its handler. */
export function ask<M extends UiMessage>(message: M): Promise<Reply<M['type']>> {
  return chrome.runtime.sendMessage(message);
}

let problem = '';
/** Null when the extension does not answer or could not read what it has saved. A page with a place for errors says so there, until there is an answer. */
export async function getState(): Promise<UiState | null> {
  const state = await ask({ type: 'UI_GET_STATE' }).catch(() => null);
  const isThere = Boolean(state && 'version' in state);
  const before = problem;
  problem = isThere ? '' : state ? t('settings_not_read', { error: errorOf(state) }) : t('no_answer');
  const place = document.getElementById('page-error');
  // What a press has led to stays there. The same text again would be read out again.
  if (place && problem !== place.textContent && (problem || place.textContent === before)) place.textContent = problem;
  return isThere ? (state as UiState) : null;
}

export const errorOf = (reply: object): string => ('error' in reply && typeof reply.error === 'string' ? reply.error : '');

/** An element the page's own html always has. */
export const byId = (id: string) => document.getElementById(id) as HTMLElement;
export const inputById = (id: string) => document.getElementById(id) as HTMLInputElement;

/** One of several buttons is the chosen one: to see, and for a screen reader. */
export function markChosen(button: Element, isChosen: boolean) {
  button.classList.toggle('active', isChosen);
  button.setAttribute('aria-pressed', String(isChosen));
}

export const t = (key: string, vars?: Record<string, unknown>) => globalThis.NsmI18n.t(key, vars);

/** Does what the person has pressed. When that fails, the page says why: the lists are read again and look as if nothing was pressed. A note says what else was done. */
export async function perform<M extends UiMessage>(message: M): Promise<Reply<M['type']>> {
  const reply = await ask(message);
  byId('page-error').textContent = errorOf(reply);
  byId('page-note').textContent = 'note' in reply && typeof reply.note === 'string' ? reply.note : '';
  return reply;
}

/** Asks before a recorded flow is deleted: its schedules go with it. */
export async function mayDeleteFlow({ id, name }: { id: string; name: string }) {
  const isScheduled = (await getState())?.schedules.some((sc) => sc.workflowId === id);
  return confirm(t(isScheduled ? 'confirm_delete_flow' : 'confirm_delete', { name }));
}

/** Tells about a version that waits; only a click installs it. */
export function showUpdate({ updateVersion }: UiState) {
  const text = byId('update-text');
  const next = updateVersion ? t('update_ready', { version: updateVersion }) : '';
  // The same text again would be read out again.
  if (text.textContent !== next) text.textContent = next;
  const button = byId('btn-update');
  button.hidden = !updateVersion;
  button.onclick = () => ask({ type: 'UI_INSTALL_UPDATE' });
}

/** The list of languages every page has. */
export function wireLanguageSwitch(onChange?: () => unknown) {
  const select = byId('lang') as HTMLSelectElement;
  for (const [code, name] of Object.entries(globalThis.NsmI18n.LANGUAGES)) select.add(new Option(name, code));
  select.addEventListener('change', async () => {
    await globalThis.NsmI18n.setLang(select.value);
    await onChange?.();
  });
}
