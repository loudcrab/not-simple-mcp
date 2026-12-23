// Every export here runs inside the page through executeScript: it may use only its own arguments and page globals.

/** Dots over the open sensitive fields of this frame, for `ms` at most. Says how many; null before the content script is here. */
export function coverSecrets(ms: number): Promise<number> | null {
  return window.__nsmCoverSecrets?.(ms) ?? null;
}

/** Puts the fields back and says how many were open all the same. */
export function uncoverSecrets(): number | null {
  return window.__nsmUncoverSecrets?.() ?? null;
}
