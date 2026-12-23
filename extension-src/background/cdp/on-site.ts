import { siteOf } from '../security/address.ts';

/** What the person allows on a tab holds for this site: the one its page is from. */
export const siteInTab = async (tabId: number) => siteOf((await chrome.tabs.get(tabId)).url);

/** JavaScript that is true on the pages of a site and in their frames. The names stand on globalThis, a page may have its own `location`. */
export const isOnSite = (site: string) =>
  `(() => {
    const page = [...(globalThis.location.ancestorOrigins || [])].pop() || globalThis.origin;
    const { hostname } = globalThis.URL.canParse(page) ? new globalThis.URL(page) : globalThis.location;
    return hostname.replace(/\\.$/, '').replace(/^www\\.(?=[^.]+\\.)/, '') === ${JSON.stringify(site)};
  })()`;
