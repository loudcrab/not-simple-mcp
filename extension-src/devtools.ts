// Not Simple MCP v2.3 — F12 DevTools Elements ($0) Live Selection Bridge
import type { DevToolsSelection, UiMessage } from './shared/messages.ts';

(function () {
  if (typeof chrome === 'undefined' || !chrome.devtools?.panels?.elements) return;

  const SYNC_EXPR = `(function(el) {
    if (!el || el.nodeType !== 1) return null;
    const ref = typeof window.__nsmGetOrAssignRef === 'function' ? window.__nsmGetOrAssignRef(el) : null;
    const fw = typeof window.__nsmInspectFramework === 'function' ? window.__nsmInspectFramework(el) : null;
    const r = el.getBoundingClientRect();
    let selector = el.tagName.toLowerCase();
    const id = el.getAttribute('id') || '';
    if (id) selector += '#' + id;
    else if (typeof el.className === 'string' && el.className.trim()) {
      selector += '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.');
    }
    const sensitive = Boolean(window.__nsmIsSensitive?.(el));
    const text = String(el.innerText || el.textContent || '');
    const attrs = {};
    for (const a of Array.from(el.attributes || []).slice(0, 20)) {
      attrs[a.name] = sensitive && a.name === 'value' ? '[REDACTED]' : String(a.value || '').slice(0, 120);
    }
    return {
      ref,
      tagName: el.tagName.toLowerCase(),
      id,
      className: typeof el.className === 'string' ? el.className.slice(0, 160) : '',
      selector,
      attributes: attrs,
      textPreview: (window.__nsmRedactText?.(el, text) ?? text).replace(/\\s+/g, ' ').trim().slice(0, 200),
      rect: {
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      },
      framework: fw,
      selectedAt: Date.now(),
    };
  })($0)`;

  function notifySelectedElement() {
    const tabId = chrome.devtools.inspectedWindow?.tabId;
    if (typeof tabId !== 'number') return;
    chrome.devtools.inspectedWindow.eval<DevToolsSelection | null>(SYNC_EXPR, (result, exceptionInfo) => {
      if (exceptionInfo || !result) return;
      chrome.runtime
        .sendMessage({
          type: 'DEVTOOLS_SELECTION_UPDATED',
          tabId,
          selection: result,
        } satisfies UiMessage)
        .catch(() => {});
    });
  }

  chrome.devtools.panels.elements.onSelectionChanged.addListener(notifySelectedElement);
  notifySelectedElement();
})();
