import { NsmError } from '../../../protocol/errors.ts';
import { coverSecrets, uncoverSecrets } from '../../page/cover.ts';
import { KeyedLock } from '../keyed-lock.ts';
import { holderOf, inTab, putBack } from '../running-call.ts';
import { tellPage } from '../to-page.ts';

const COVERED = 'Passwords, card numbers and codes that are open on this page are drawn as dots in the picture: the dots are not their value.';
/** A picture takes a second. Should the service worker end in the middle, the page puts itself back after this time. */
const COVER_MS = 40_000;

/** The end of one picture opens the fields for another one, and the picker of the person does not wait for the calls of an agent. */
const oneAtATime = new KeyedLock();

const noPicture = (why: string) => new NsmError('SECURITY_BLOCKED', `SecurityBlockedError: No picture was taken: ${why}`);

/** Runs one of the two functions in every frame and adds up what they say. */
async function inFrames(tabId: number, func: (ms: number) => unknown, ms: number): Promise<number> {
  const target = { tabId, allFrames: true };
  let over = false;
  /** By document. Asked again because of another frame, a field that has been put back would count as open. */
  const counts = new Map<string, number>();
  const run = async () => {
    // More than twice only where frames come and go.
    for (let tries = 0; tries < 4 && !over; tries++) {
      const frames = await chrome.scripting.executeScript({ target, func, args: [ms], injectImmediately: true });
      const isReady = frames.every(({ result }) => typeof result === 'number');
      for (const { documentId, result } of frames) if (typeof result === 'number' && !counts.has(documentId)) counts.set(documentId, result);
      if (isReady) return [...counts.values()].reduce((sum, count) => sum + count, 0);
      if (!over) await chrome.scripting.executeScript({ target, files: ['content/cover-secrets.js'], injectImmediately: true });
    }
    throw new Error('A frame of the page did not answer.');
  };
  try {
    return await inTab(tabId, 'Covering the passwords on the page', run, 10_000);
  } catch (err) {
    if (err instanceof NsmError) throw err;
    const why = String((err as Error)?.message ?? err);
    const { url = '' } = await chrome.tabs.get(tabId).catch(() => ({ url: 'https:' }));
    // Of its own pages Chrome gives an extension no picture either, and the one it shows instead of a site has no fields.
    if (!/^(?:https?|file):/.test(url) || /error page/i.test(why)) return 0;
    throw noPicture(`the passwords on this page could not be covered. ${why}`);
  } finally {
    over = true;
  }
}

/**
 * Every picture for an agent is taken in here: without the panels of the extension, and with dots over the sensitive fields
 * that are open on the page. When that does not work, there is no picture.
 */
export const takePicture = <T extends object>(tabId: number, take: () => Promise<T>, ms = COVER_MS): Promise<T & { note?: string }> =>
  oneAtATime.run(tabId, () => coverAndTake(tabId, take, ms), (turn) => holderOf(tabId)?.race(turn) ?? turn);

async function coverAndTake<T extends object>(tabId: number, take: () => Promise<T>, ms: number): Promise<T & { note?: string }> {
  try {
    const [covered] = await Promise.all([inFrames(tabId, coverSecrets, ms), tellPage(tabId, { type: 'HIDE_FOR_TOOL_USE' })]);
    const picture = await take();
    if ((await inFrames(tabId, uncoverSecrets, 0)) > 0) {
      throw noPicture('a password, a card number or a code was open on the page while it was taken. Take it again.');
    }
    return covered ? { ...picture, note: COVERED } : picture;
  } catch (err) {
    // Also after the call has been stopped.
    await putBack(tabId, chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: uncoverSecrets, injectImmediately: true }));
    throw err;
  } finally {
    await tellPage(tabId, { type: 'SHOW_AFTER_TOOL_USE' });
  }
}
