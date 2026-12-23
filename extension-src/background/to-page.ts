import type { OffscreenMessage, PageMessage } from '../shared/messages.ts';
import { withTimeout } from './running-call.ts';

/** Tells the content script of a tab something; a tab without the script is not an error. */
export async function tellPage(tabId: number, message: PageMessage): Promise<void> {
  try {
    // A page behind an open dialog never answers.
    await withTimeout(message.type, 2000, chrome.tabs.sendMessage(tabId, message));
  } catch {}
}

export type OffscreenReply<T> = ({ success: true } & T) | { success?: false; error?: string } | undefined;

export function askOffscreen<T>(message: OffscreenMessage): Promise<OffscreenReply<T>> {
  return chrome.runtime.sendMessage(message);
}
