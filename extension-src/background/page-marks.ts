// Which pages hold a value that a person typed for an agent, and in which pages code of an agent ran. Both last as long as
// the document, also when the person comes back to it, and outlive a restart of the service worker.
import { NsmError } from '../../protocol/errors.ts';
import { REDACTED } from '../shared/sensitive.ts';
import { once, sessionStore } from './storage.ts';

export interface PageMark {
  tabId: number;
  documentId: string;
  origin: string;
}
export type PageMarks = Record<'secret' | 'code', PageMark[]>;

let marks: PageMarks = { secret: [], code: [] };
/** Tabs that show a page with a secret, and that document, for events that cannot wait for an answer of Chrome. */
const holding = new Map<number, string>();

export const holdsSecret = (tabId: number) => holding.has(tabId);
/** The document with the secret that the tab shows now. */
export const heldDocument = (tabId: number) => holding.get(tabId);
export const tabsWithSecret = () => [...holding.keys()];
/** An address as a log keeps it, without asking the page: of a page with a secret only the site. */
export const addressForLog = (tabId: number, url = '') => (holdsSecret(tabId) ? `${URL.canParse(url) ? new URL(url).origin : ''}/${REDACTED}` : url);

/** The document a tab shows now. */
export async function pageIn(tabId: number): Promise<PageMark | null> {
  if (typeof chrome === 'undefined') return null;
  const frame = await chrome.webNavigation?.getFrame?.({ tabId, frameId: 0 }).catch(() => null);
  if (!frame?.documentId || !URL.canParse(frame.url)) return null;
  return { tabId, documentId: frame.documentId, origin: new URL(frame.url).origin };
}

/** Chrome can bring back the last 6 pages of a tab, older ones are gone for good. */
const PAGES_OF_A_TAB = 8;

const save = () => sessionStore.set({ nsmPageMarks: marks }).catch(() => {});

/** False when it was marked before. */
function add(kind: keyof PageMarks, page: PageMark): boolean {
  if (marks[kind].some((m) => m.documentId === page.documentId)) return false;
  const ofThisTab = marks[kind].filter((m) => m.tabId === page.tabId);
  marks[kind] = [...marks[kind].filter((m) => m.tabId !== page.tabId), ...ofThisTab.slice(1 - PAGES_OF_A_TAB), page];
  void save();
  return true;
}

function remove(kind: keyof PageMarks, page: PageMark) {
  marks[kind] = marks[kind].filter((m) => m.documentId !== page.documentId);
  void save();
}

/** A marked page of this site that is open. One without an address of its own, as about:blank, may belong to any site. */
export async function openPageWith(kind: keyof PageMarks, origin: string): Promise<PageMark | null> {
  for (const mark of marks[kind]) {
    if (mark.origin !== origin && mark.origin !== 'null' && origin !== 'null') continue;
    if ((await pageIn(mark.tabId))?.documentId === mark.documentId) return mark;
  }
  return null;
}

export function holdSecret(page: PageMark): boolean {
  holding.set(page.tabId, page.documentId);
  return add('secret', page);
}

/** Only for a page that never got the value. */
export function releaseSecret(page: PageMark) {
  holding.delete(page.tabId);
  remove('secret', page);
}

/** Raw data of a site stays closed while a page of it holds a secret: nobody looks through it before the agent gets it. */
export async function assertNoSecret(tabId: number, url = '') {
  if (marks.secret.length === 0) return;
  const origins = [(await pageIn(tabId))?.origin ?? 'null', ...(URL.canParse(url) ? [new URL(url).origin] : [])];
  for (const origin of origins) {
    const held = await openPageWith('secret', origin);
    if (!held) continue;
    throw new NsmError(
      'SECURITY_BLOCKED',
      `SecurityBlockedError: The page in tab ${held.tabId} holds a value the person typed. While it is open, tools that run your code or read raw data do not work on this site. Finish the step, then reload that page.`
    );
  }
}

export async function noteAgentCode(tabId: number): Promise<{ undo(): void }> {
  await loadPageMarks();
  const page = await pageIn(tabId);
  const isNew = page !== null && add('code', page);
  return { undo: () => void (isNew && remove('code', page)) };
}

/** Before code of an agent reaches a page. Marked first and checked second, so a form that opens meanwhile sees the mark. */
export async function beforeAgentCode(tabId: number) {
  const note = await noteAgentCode(tabId);
  await assertNoSecret(tabId).catch((err) => {
    note.undo();
    throw err;
  });
}

/** Without them nobody knows which page holds a secret: no tool may run then. */
export const loadPageMarks = once(async () => {
  marks = (await sessionStore.get('nsmPageMarks')).nsmPageMarks ?? marks;
  for (const mark of marks.secret) if ((await pageIn(mark.tabId))?.documentId === mark.documentId) holding.set(mark.tabId, mark.documentId);
});

export function registerPageMarkListeners() {
  chrome.webNavigation.onCommitted.addListener(({ tabId, frameId, documentId }) => {
    if (frameId !== 0) return;
    if (marks.secret.some((m) => m.documentId === documentId)) holding.set(tabId, documentId);
    else holding.delete(tabId);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    holding.delete(tabId);
    for (const mark of [...marks.secret, ...marks.code].filter((m) => m.tabId === tabId)) {
      remove('secret', mark);
      remove('code', mark);
    }
  });
}
