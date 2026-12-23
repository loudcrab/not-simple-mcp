// F12 DevTools Elements ($0) Live Selection Bridge
import { inspectFramework } from './page/framework.ts';
import type { DevToolsSelection, UiMessage } from './shared/messages.ts';
import { hideMembers } from './shared/sensitive.ts';

(function () {
  if (typeof chrome === 'undefined' || !chrome.devtools?.panels?.elements) return;

  const SYNC_EXPR = `(function(el) {
    if (!el || el.nodeType !== 1) return null;
    const ref = typeof window.__nsmGetOrAssignRef === 'function' ? window.__nsmGetOrAssignRef(el) : null;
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
      secret: window.__nsmSecretFor?.(el) ?? { isField: true, texts: [] },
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
      selectedAt: Date.now(),
    };
  })($0)`;

  function notifySelectedElement() {
    const tabId = chrome.devtools.inspectedWindow?.tabId;
    if (typeof tabId !== 'number') return;
    const { inspectedWindow } = chrome.devtools;
    // Beside the content scripts, where the page cannot change what is read; only the framework data is among its own scripts.
    inspectedWindow.eval<(DevToolsSelection & { secret: PageSecret }) | null>(SYNC_EXPR, { useContentScriptContext: true }, (result, exceptionInfo) => {
      if (exceptionInfo || !result) return;
      const { secret, ...selection } = result;
      inspectedWindow.eval<NsmFrameworkInfo | null>(`(${inspectFramework})($0, ${JSON.stringify(secret)})`, (...[framework]) => {
        chrome.runtime
          .sendMessage({
            type: 'DEVTOOLS_SELECTION_UPDATED',
            tabId,
            selection: { ...selection, framework: hideMembers(framework ?? null) },
          } satisfies UiMessage)
          .catch(() => {});
      });
    });
  }

  chrome.devtools.panels.elements.onSelectionChanged.addListener(notifySelectedElement);
  notifySelectedElement();
})();
