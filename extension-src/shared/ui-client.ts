import type { UiApi } from '../background/ui-api.ts';
import type { UiMessage } from './messages.ts';

type Reply<T extends UiMessage['type']> = Awaited<ReturnType<UiApi[T]>> | { ok: false; error: string };
export type UiState = Awaited<ReturnType<UiApi['UI_GET_STATE']>>;

/** Asks the service worker; the reply type comes from its handler. */
export function ask<M extends UiMessage>(message: M): Promise<Reply<M['type']>> {
  return chrome.runtime.sendMessage(message);
}

export async function getState(): Promise<UiState | null> {
  const state = await ask({ type: 'UI_GET_STATE' }).catch(() => null);
  return state && 'version' in state ? state : null;
}

export const errorOf = (reply: object): string => ('error' in reply && typeof reply.error === 'string' ? reply.error : '');

/** An element the page's own html always has. */
export const byId = (id: string) => document.getElementById(id) as HTMLElement;
export const inputById = (id: string) => document.getElementById(id) as HTMLInputElement;

export const t = (key: string, vars?: Record<string, unknown>) => globalThis.NsmI18n.t(key, vars);

/** Does what the person has pressed. When that fails, the page says why: the lists are read again and look as if nothing was pressed. */
export async function perform<M extends UiMessage>(message: M): Promise<Reply<M['type']>> {
  const reply = await ask(message);
  byId('page-error').textContent = errorOf(reply);
  return reply;
}

/** The EN | RU switch every page has. */
export function wireLanguageSwitch(onChange?: () => unknown) {
  for (const btn of document.querySelectorAll('[data-lang-opt]')) {
    btn.addEventListener('click', async () => {
      await globalThis.NsmI18n.setLang(btn.getAttribute('data-lang-opt') || 'en');
      await onChange?.();
    });
  }
}
