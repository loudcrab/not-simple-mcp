export function installClickGuard() {
  if (window.__nsmBgClickGuard) return;
  window.__nsmBgClickGuard = true;
  document.addEventListener(
    'click',
    (e) => {
      if (e.isTrusted && document.hasFocus()) return;
      const from = e.target as Element | null;
      const a = from && from.closest ? from.closest<HTMLAnchorElement>('a[href]') : null;
      if (!a) return;
      const target = (a.getAttribute('target') || '').toLowerCase();
      if (target === '_blank' || e.ctrlKey || e.metaKey || e.button === 1) {
        e.preventDefault();
        e.stopImmediatePropagation();
        chrome.runtime.sendMessage({
          type: 'OPEN_BG_TAB_FROM_GUARD',
          url: a.href,
        });
      }
    },
    true
  );
}
