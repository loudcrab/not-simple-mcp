// Not Simple MCP v2.3 — DevTools Audits (WCAG 2.1 A11y/SEO, Automated Performance Insights, Memory),
// React/Vue/Svelte + CSS Cascade Element Inspector, Multi-Sticker Page Annotator, Storage & Chrome Context.

const SENSITIVE_STORAGE_RE = /(?:token|session|auth|jwt|password|passwd|secret|key|sid|csrf)/i;

export async function handleA11ySeoAudit(tabId, args = {}) {
  const maxIssues = Number(args.maxIssues || 60);
  const res = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    args: [maxIssues],
    func: (limit) => {
      const issues = [];
      let critical = 0;
      let serious = 0;
      let moderate = 0;
      let minor = 0;

      function assignRef(el) {
        if (typeof window.__nsmGetOrAssignRef === 'function') {
          return window.__nsmGetOrAssignRef(el);
        }
        return null;
      }

      function addIssue(severity, category, message, el = null) {
        if (severity === 'critical') critical++;
        else if (severity === 'serious') serious++;
        else if (severity === 'moderate') moderate++;
        else minor++;
        if (issues.length < limit) {
          issues.push({
            severity,
            category,
            message,
            ref: el ? assignRef(el) : null,
            tag: el?.tagName?.toLowerCase() || null,
          });
        }
      }

      function parseRgb(str) {
        const m = String(str || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
        if (!m) return null;
        return {
          r: Number(m[1]),
          g: Number(m[2]),
          b: Number(m[3]),
          a: m[4] !== undefined ? Number(m[4]) : 1,
        };
      }

      function relLuminance({ r, g, b }) {
        const conv = (v) => {
          const c = v / 255;
          return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * conv(r) + 0.7152 * conv(g) + 0.0722 * conv(b);
      }

      function getEffectiveBg(el) {
        let cur = el;
        while (cur && cur.nodeType === 1) {
          const c = parseRgb(window.getComputedStyle(cur).backgroundColor);
          if (c && c.a > 0.15) return c;
          cur = cur.parentElement;
        }
        return { r: 255, g: 255, b: 255, a: 1 };
      }

      // 1. Document language & SEO checks
      if (!document.documentElement.getAttribute('lang')) {
        addIssue('serious', 'a11y', 'Missing <html lang="..."> attribute');
      }
      if (!document.title || !document.title.trim()) {
        addIssue('serious', 'seo', 'Missing or empty <title> element');
      }
      const metaDesc = document.querySelector('meta[name="description"]')?.getAttribute('content');
      if (!metaDesc || !metaDesc.trim()) {
        addIssue('moderate', 'seo', 'Missing <meta name="description">');
      }
      if (!document.querySelector('meta[name="viewport"]')) {
        addIssue('moderate', 'seo', 'Missing responsive <meta name="viewport">');
      }

      // 2. Heading hierarchy
      let prevLevel = 0;
      let h1Count = 0;
      document.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((h) => {
        const lvl = Number(h.tagName[1]);
        if (lvl === 1) h1Count++;
        if (prevLevel > 0 && lvl - prevLevel > 1) {
          addIssue('moderate', 'a11y', `Skipped heading level <h${prevLevel}> -> <h${lvl}>`, h);
        }
        prevLevel = lvl;
      });
      if (h1Count === 0) addIssue('moderate', 'seo', 'No <h1> heading found on page');

      // 3. Images missing alt
      document.querySelectorAll('img').forEach((img) => {
        if (!img.hasAttribute('alt') && img.getAttribute('role') !== 'presentation') {
          addIssue('serious', 'a11y', `Image missing alt attribute (src=${String(img.src).slice(0, 60)})`, img);
        }
      });

      // 4. Duplicate IDs
      const seenIds = new Set();
      document.querySelectorAll('[id]').forEach((el) => {
        if (el.id && seenIds.has(el.id)) {
          addIssue('moderate', 'a11y', `Duplicate DOM id="${el.id}"`, el);
        }
        seenIds.add(el.id);
      });

      // 5. Form inputs missing accessible label
      document.querySelectorAll('input:not([type="hidden"]), select, textarea').forEach((el) => {
        const hasLabel =
          Boolean(el.getAttribute('aria-label')) ||
          Boolean(el.getAttribute('aria-labelledby')) ||
          Boolean(el.getAttribute('placeholder')) ||
          Boolean(el.closest('label')) ||
          (el.id && Boolean(document.querySelector(`label[for="${CSS.escape(el.id)}"]`)));
        if (!hasLabel) {
          addIssue('critical', 'a11y', `Form control <${el.tagName.toLowerCase()}> has no accessible label`, el);
        }
      });

      // 6. Interactive buttons/links without accessible name & tiny tap targets & contrast sample
      let checkedContrast = 0;
      document.querySelectorAll('button, a, [role="button"], p, span, h1, h2, h3, label').forEach((el) => {
        const st = window.getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden') return;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;

        const tag = el.tagName.toLowerCase();
        if (tag === 'button' || tag === 'a' || el.getAttribute('role') === 'button') {
          const text = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
          if (!text && !el.querySelector('img[alt]')) {
            addIssue('critical', 'a11y', `Empty interactive <${tag}> missing accessible text/aria-label`, el);
          }
          if (rect.width < 22 || rect.height < 22) {
            addIssue('minor', 'a11y', `Small tap target (${Math.round(rect.width)}x${Math.round(rect.height)}px < 24px)`, el);
          }
        }

        if (checkedContrast < 45 && el.childNodes.length === 1 && el.firstChild?.nodeType === 3 && el.firstChild.textContent.trim()) {
          checkedContrast++;
          const fg = parseRgb(st.color);
          const bg = getEffectiveBg(el);
          if (fg && bg && fg.a > 0.2) {
            const l1 = relLuminance(fg);
            const l2 = relLuminance(bg);
            const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
            const fontSize = parseFloat(st.fontSize) || 14;
            const isLarge = fontSize >= 18 || (fontSize >= 14 && parseInt(st.fontWeight, 10) >= 700);
            const minRatio = isLarge ? 3.0 : 4.5;
            if (ratio < minRatio) {
              addIssue(
                'serious',
                'contrast',
                `Low contrast ratio ${ratio.toFixed(2)}:1 (expected >= ${minRatio}:1) on "${el.firstChild.textContent.trim().slice(0, 35)}"`,
                el
              );
            }
          }
        }
      });

      const penalty = critical * 12 + serious * 6 + moderate * 3 + minor * 1;
      const a11yScore = Math.max(0, 100 - penalty);

      return {
        url: location.href,
        a11yScore,
        summary: { critical, serious, moderate, minor, totalIssues: critical + serious + moderate + minor },
        seo: {
          titleLength: (document.title || '').length,
          hasDescription: Boolean(metaDesc),
          canonical: document.querySelector('link[rel="canonical"]')?.href || '',
          h1Count,
          hasOgImage: Boolean(document.querySelector('meta[property="og:image"]')),
        },
        issues,
      };
    },
  });

  return res?.[0]?.result || { error: 'Audit failed' };
}

export async function handlePerformanceAudit(cdp, tabId, args = {}) {
  const action = args.action || 'snapshot';
  if (action === 'start_trace') {
    return cdp.startTrace(tabId, args.categories);
  }
  if (action === 'stop_trace') {
    const traceOut = await cdp.stopTrace(tabId);
    const insights = await collectPagePerformanceInsights(tabId).catch(() => null);
    return insights ? { ...traceOut, insights } : traceOut;
  }

  const [cdpMetrics, pagePerf, insights] = await Promise.all([
    cdp.getPerformanceMetrics(tabId).catch(() => ({})),
    chrome.scripting
      .executeScript({
        target: { tabId },
        world: 'MAIN',
        func: () => {
          const nav = performance.getEntriesByType('navigation')[0];
          const paints = {};
          performance.getEntriesByType('paint').forEach((p) => {
            paints[p.name] = Math.round(p.startTime);
          });
          let cls = 0;
          try {
            performance.getEntriesByType('layout-shift').forEach((s) => {
              if (!s.hadRecentInput) cls += s.value || 0;
            });
          } catch {}
          const resources = performance
            .getEntriesByType('resource')
            .map((r) => ({
              name: r.name.slice(0, 140),
              type: r.initiatorType,
              durationMs: Math.round(r.duration),
              transferKB: Number(((r.transferSize || 0) / 1024).toFixed(1)),
              renderBlocking: r.renderBlockingStatus === 'blocking' || undefined,
            }))
            .sort((a, b) => b.durationMs - a.durationMs)
            .slice(0, 15);

          return {
            ttfbMs: nav ? Math.round(nav.responseStart - nav.requestStart) : null,
            domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
            loadEventMs: nav ? Math.round(nav.loadEventEnd) : null,
            fcpMs: paints['first-contentful-paint'] ?? null,
            cls: Number(cls.toFixed(4)),
            totalResources: performance.getEntriesByType('resource').length,
            slowestResources: resources,
          };
        },
      })
      .then((r) => r?.[0]?.result || {})
      .catch(() => ({})),
    action === 'insights' || args.includeInsights !== false
      ? collectPagePerformanceInsights(tabId).catch(() => null)
      : Promise.resolve(null),
  ]);

  const out = {
    tabId,
    action,
    webVitals: pagePerf,
    cdpMetrics: {
      JSHeapUsedMB: Number(((cdpMetrics.JSHeapUsedSize || 0) / (1024 * 1024)).toFixed(2)),
      Nodes: cdpMetrics.Nodes ?? null,
      Documents: cdpMetrics.Documents ?? null,
      ScriptDurationSec: cdpMetrics.ScriptDuration ?? null,
      LayoutDurationSec: cdpMetrics.LayoutDuration ?? null,
      TaskDurationSec: cdpMetrics.TaskDuration ?? null,
    },
  };
  if (insights) out.insights = insights;
  return out;
}

async function collectPagePerformanceInsights(tabId) {
  const res = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: () => {
      const assignRef = (el) =>
        el && typeof window.__nsmGetOrAssignRef === 'function' ? window.__nsmGetOrAssignRef(el) : null;

      const describeEl = (el) => {
        if (!el || !el.tagName) return null;
        let sel = el.tagName.toLowerCase();
        if (el.id) sel += `#${el.id}`;
        else if (typeof el.className === 'string' && el.className.trim()) {
          sel += '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.');
        }
        return {
          ref: assignRef(el),
          selector: sel,
          text: String(el.innerText || el.getAttribute?.('alt') || '').replace(/\s+/g, ' ').trim().slice(0, 80),
        };
      };

      const nav = performance.getEntriesByType('navigation')[0];
      const ttfbMs = nav ? Math.max(0, Math.round(nav.responseStart - nav.requestStart)) : 0;

      // 1. LCP Culprit Breakdown
      let lcpCulprit = null;
      try {
        const lcpEntries = performance.getEntriesByType('largest-contentful-paint');
        const lastLcp = lcpEntries[lcpEntries.length - 1];
        if (lastLcp) {
          const lcpTime = Math.round(lastLcp.startTime);
          let resDelay = 0;
          let resDuration = 0;
          if (lastLcp.url) {
            const matchRes = performance.getEntriesByType('resource').find((r) => r.name === lastLcp.url);
            if (matchRes) {
              resDelay = Math.max(0, Math.round(matchRes.startTime - ttfbMs));
              resDuration = Math.round(matchRes.duration);
            }
          }
          const renderDelay = Math.max(0, lcpTime - ttfbMs - resDelay - resDuration);
          lcpCulprit = {
            lcpMs: lcpTime,
            size: lastLcp.size,
            url: lastLcp.url || undefined,
            element: describeEl(lastLcp.element),
            phasesMs: {
              ttfb: ttfbMs,
              resourceLoadDelay: resDelay,
              resourceLoadDuration: resDuration,
              elementRenderDelay: renderDelay,
            },
          };
        }
      } catch {}

      // 2. CLS Shifting Element Culprits
      const clsByNode = new Map();
      let totalCls = 0;
      try {
        for (const entry of performance.getEntriesByType('layout-shift')) {
          if (entry.hadRecentInput) continue;
          totalCls += entry.value || 0;
          for (const src of entry.sources || []) {
            const node = src?.node;
            const key = node || 'anonymous';
            const prev = clsByNode.get(key) || { score: 0, count: 0, element: describeEl(node) };
            prev.score += entry.value || 0;
            prev.count++;
            clsByNode.set(key, prev);
          }
        }
      } catch {}
      const clsCulprits = Array.from(clsByNode.values())
        .sort((a, b) => b.score - a.score)
        .slice(0, 8)
        .map((c) => ({
          shiftScore: Number(c.score.toFixed(4)),
          shiftEvents: c.count,
          element: c.element,
        }));

      // 3. Long Animation Frames (LoAF) & Long Tasks (>50ms)
      const longFrames = [];
      try {
        for (const loaf of performance.getEntriesByType('long-animation-frame')) {
          longFrames.push({
            durationMs: Math.round(loaf.duration),
            blockingDurationMs: Math.round(loaf.blockingDuration || 0),
            startTimeMs: Math.round(loaf.startTime),
            scripts: (loaf.scripts || []).slice(0, 4).map((s) => ({
              invoker: s.invoker || '',
              sourceURL: s.sourceURL || '',
              sourceFunctionName: s.sourceFunctionName || '',
              durationMs: Math.round(s.duration || 0),
            })),
          });
        }
      } catch {}
      if (longFrames.length === 0) {
        try {
          for (const lt of performance.getEntriesByType('longtask')) {
            longFrames.push({
              durationMs: Math.round(lt.duration),
              startTimeMs: Math.round(lt.startTime),
              name: lt.name,
            });
          }
        } catch {}
      }
      longFrames.sort((a, b) => b.durationMs - a.durationMs);

      // 4. Render-Blocking Resources
      const renderBlockingResources = performance
        .getEntriesByType('resource')
        .filter((r) => r.renderBlockingStatus === 'blocking')
        .map((r) => ({
          url: r.name.slice(0, 160),
          type: r.initiatorType,
          durationMs: Math.round(r.duration),
        }))
        .slice(0, 12);

      // 5. Custom User Timing Tracks (performance.measure / performance.mark)
      const measures = performance
        .getEntriesByType('measure')
        .map((m) => ({
          name: m.name,
          durationMs: Number(m.duration.toFixed(2)),
          startTimeMs: Math.round(m.startTime),
        }))
        .sort((a, b) => b.durationMs - a.durationMs)
        .slice(0, 25);

      const recommendations = [];
      if (lcpCulprit && lcpCulprit.lcpMs > 2500) {
        recommendations.push(
          `LCP is ${lcpCulprit.lcpMs}ms (>2500ms); largest phase is ${
            Object.entries(lcpCulprit.phasesMs).sort((a, b) => b[1] - a[1])[0][0]
          }.`
        );
      }
      if (totalCls > 0.1) {
        recommendations.push(`CLS is ${totalCls.toFixed(3)} (>0.10); inspect top shifting elements in clsCulprits.`);
      }
      if (renderBlockingResources.length > 0) {
        recommendations.push(`${renderBlockingResources.length} render-blocking CSS/JS resource(s) delay initial paint.`);
      }
      if (longFrames.length > 0) {
        recommendations.push(`${longFrames.length} long main-thread frame(s) >50ms detected (max ${longFrames[0].durationMs}ms).`);
      }

      return {
        lcpCulprit,
        totalCls: Number(totalCls.toFixed(4)),
        clsCulprits,
        longMainThreadFrames: longFrames.slice(0, 12),
        renderBlockingResources,
        customUserTimingMeasures: measures,
        recommendations,
      };
    },
  });
  return res?.[0]?.result || null;
}

export async function handleInspectElement(cdp, tabId, args = {}, devToolsSelection = null) {
  let { ref, selector } = args;
  const fromDevTools = Boolean(args.fromDevTools);

  if (fromDevTools) {
    if (!devToolsSelection) {
      throw new Error(
        'No element selected in F12 DevTools Elements ($0) for this tab yet. Open Chrome DevTools (F12) -> Elements and click a node, or pass ref / selector.'
      );
    }
    ref = devToolsSelection.ref || ref;
    selector = !ref ? devToolsSelection.selector || selector : selector;
  }

  if (!ref && !selector) {
    throw new Error('Provide ref, selector, or fromDevTools=true for inspect_element');
  }

  const res = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    args: [ref || null, selector || null, args.includeFramework !== false],
    func: (targetRef, sel, wantFramework) => {
      let el = null;
      if (targetRef && window.__nsmElementMap?.[targetRef]) {
        el = window.__nsmElementMap[targetRef].deref();
      } else if (sel) {
        el = document.querySelector(sel);
      }
      if (!el || !el.isConnected) {
        return { error: `Element ${targetRef || sel} not found or detached` };
      }

      const assignedRef =
        targetRef || (typeof window.__nsmGetOrAssignRef === 'function' ? window.__nsmGetOrAssignRef(el) : null);
      const st = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const attrs = {};
      for (const a of el.attributes) attrs[a.name] = a.value.slice(0, 120);

      const pathParts = [];
      let cur = el;
      while (cur && cur.nodeType === 1 && pathParts.length < 6) {
        let part = cur.tagName.toLowerCase();
        if (cur.id) part += `#${cur.id}`;
        else if (cur.className && typeof cur.className === 'string') {
          const cls = cur.className.trim().split(/\s+/).slice(0, 2).join('.');
          if (cls) part += `.${cls}`;
        }
        pathParts.unshift(part);
        cur = cur.parentElement;
      }

      const framework =
        wantFramework && typeof window.__nsmInspectFramework === 'function'
          ? window.__nsmInspectFramework(el)
          : null;

      return {
        ref: assignedRef,
        tagName: el.tagName.toLowerCase(),
        domPath: pathParts.join(' > '),
        attributes: attrs,
        textPreview: (el.innerText || el.textContent || '').trim().slice(0, 200),
        rect: {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
        computedStyles: {
          display: st.display,
          position: st.position,
          zIndex: st.zIndex,
          opacity: st.opacity,
          color: st.color,
          backgroundColor: st.backgroundColor,
          fontSize: st.fontSize,
          fontFamily: st.fontFamily,
          margin: st.margin,
          padding: st.padding,
          borderRadius: st.borderRadius,
          overflow: st.overflow,
        },
        framework: framework || undefined,
      };
    },
  });

  const data = res?.[0]?.result;
  if (!data || data.error) {
    if (fromDevTools && devToolsSelection) {
      return { ...devToolsSelection, fromDevToolsCache: true };
    }
    throw new Error(data?.error || 'inspect_element failed');
  }

  if (args.includeCascade !== false && args.includeCssCascade !== false && cdp?.getCssCascadeForElement) {
    const cascade = await cdp
      .getCssCascadeForElement(tabId, { ref: data.ref || ref, selector })
      .catch(() => null);
    if (cascade) {
      data.cssCascade = cascade;
    }
  }
  if (fromDevTools) data.fromDevTools = true;
  return data;
}

export async function handlePageAnnotate(tabId, args = {}, stickerManager = null) {
  const action = args.action || 'show';

  if (action === 'freeze_animations' || action === 'unfreeze_animations') {
    const frozen = action === 'freeze_animations';
    if (stickerManager?.ensureVisualIndicator) {
      await stickerManager.ensureVisualIndicator(tabId);
    }
    await chrome.tabs.sendMessage(tabId, { type: 'NSM_SET_ANIMATION_FREEZE', frozen }).catch(() => {});
    return { status: frozen ? 'animations_frozen' : 'animations_resumed', tabId, frozen };
  }

  if (
    ['start_stickers', 'list_stickers', 'resolve_sticker', 'clear_stickers'].includes(action) &&
    stickerManager
  ) {
    return stickerManager.handleAction(tabId, args);
  }

  const res = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    args: [action, Number(args.maxBadges || 60)],
    func: (act, limit) => {
      const EXISTING_ID = 'nsm-som-overlay';
      const old = document.getElementById(EXISTING_ID);
      if (old) old.remove();
      if (act === 'clear') return { status: 'cleared', count: 0, elements: [] };

      const overlay = document.createElement('div');
      overlay.id = EXISTING_ID;
      overlay.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483644;';
      const sr = overlay.attachShadow({ mode: 'open' });

      const interactive = Array.from(
        document.querySelectorAll(
          'a[href], button, input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [role="tab"]'
        )
      );

      const palette = ['#0ea5e9', '#8b5cf6', '#10b981', '#f59e0b', '#ec4899'];
      const legend = [];
      let idx = 0;

      for (const el of interactive) {
        if (idx >= limit) break;
        const rect = el.getBoundingClientRect();
        if (rect.width < 4 || rect.height < 4) continue;
        if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) {
          continue;
        }
        const st = window.getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') continue;

        idx++;
        const ref = typeof window.__nsmGetOrAssignRef === 'function' ? window.__nsmGetOrAssignRef(el) : null;

        const color = palette[(idx - 1) % palette.length];
        const box = document.createElement('div');
        box.style.cssText = `position:fixed;left:${Math.round(rect.left)}px;top:${Math.round(rect.top)}px;width:${Math.round(rect.width)}px;height:${Math.round(rect.height)}px;border:2px solid ${color};border-radius:4px;box-sizing:border-box;`;

        const tag = document.createElement('span');
        tag.textContent = String(idx);
        tag.style.cssText = `position:absolute;top:-16px;left:0;background:${color};color:#fff;font:bold 11px monospace;padding:1px 5px;border-radius:4px;box-shadow:0 1px 4px rgba(0,0,0,0.4);`;
        box.appendChild(tag);
        sr.appendChild(box);

        legend.push({
          index: idx,
          ref,
          tag: el.tagName.toLowerCase(),
          name: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 80),
          rect: { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) },
        });
      }

      document.documentElement.appendChild(overlay);
      return { status: 'annotated', count: legend.length, elements: legend };
    },
  });

  return res?.[0]?.result || { count: 0, elements: [] };
}

export async function handleStorageManager(_cdp, tabId, tabUrl, args = {}) {
  const action = args.action;
  const includeSecrets = Boolean(args.includeSecrets);

  const redactValue = (k, v) => {
    if (!includeSecrets && SENSITIVE_STORAGE_RE.test(String(k))) return '[REDACTED]';
    return String(v ?? '');
  };

  if (action === 'get_cookies') {
    const cookies = await chrome.cookies.getAll({ url: args.url || tabUrl });
    return {
      count: cookies.length,
      cookies: cookies.map((c) => ({
        name: c.name,
        value: redactValue(c.name, c.value),
        domain: c.domain,
        path: c.path,
        httpOnly: c.httpOnly,
        secure: c.secure,
      })),
    };
  }

  if (action === 'set_cookie') {
    if (!args.name) throw new Error('name is required for set_cookie');
    const created = await chrome.cookies.set({
      url: args.url || tabUrl,
      name: args.name,
      value: String(args.value ?? ''),
      domain: args.domain,
      path: args.path || '/',
      secure: args.secure !== undefined ? Boolean(args.secure) : undefined,
      httpOnly: Boolean(args.httpOnly),
      expirationDate: args.expirationDate,
    });
    return { set: true, cookie: created };
  }

  if (action === 'delete_cookie') {
    if (!args.name) throw new Error('name is required for delete_cookie');
    const removed = await chrome.cookies.remove({ url: args.url || tabUrl, name: args.name });
    return { deleted: Boolean(removed), name: args.name };
  }

  if (action === 'get_storage' || action === 'set_storage' || action === 'remove_storage' || action === 'clear_storage') {
    const storeType = args.storageType === 'session' ? 'sessionStorage' : 'localStorage';
    const res = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      args: [action, storeType, args.key || null, args.value ?? null, includeSecrets],
      func: (act, sType, k, val, reveal) => {
        const store = window[sType];
        const secRe = /(?:token|session|auth|jwt|password|passwd|secret|key|sid|csrf)/i;
        if (act === 'set_storage') {
          if (!k) return { error: 'key is required' };
          store.setItem(k, String(val ?? ''));
          return { set: true, key: k };
        }
        if (act === 'remove_storage') {
          if (!k) return { error: 'key is required' };
          store.removeItem(k);
          return { removed: true, key: k };
        }
        if (act === 'clear_storage') {
          store.clear();
          return { cleared: true, storageType: sType };
        }
        const items = {};
        for (let i = 0; i < store.length; i++) {
          const itemKey = store.key(i);
          if (k && itemKey !== k) continue;
          const raw = store.getItem(itemKey) || '';
          items[itemKey] = !reveal && secRe.test(itemKey) ? '[REDACTED]' : raw.slice(0, 4000);
        }
        return { storageType: sType, count: Object.keys(items).length, items };
      },
    });
    return res?.[0]?.result || {};
  }

  if (action === 'export_state') {
    const [cookies, localData] = await Promise.all([
      chrome.cookies.getAll({ url: args.url || tabUrl }),
      chrome.scripting
        .executeScript({
          target: { tabId },
          world: 'MAIN',
          func: () => ({
            origin: location.origin,
            localStorage: Object.entries(localStorage),
          }),
        })
        .then((r) => r?.[0]?.result || { origin: '', localStorage: [] }),
    ]);
    return {
      origin: localData.origin,
      cookies: cookies.map((c) => ({
        ...c,
        value: redactValue(c.name, c.value),
      })),
      localStorage: localData.localStorage.map(([k, v]) => [k, redactValue(k, v)]),
    };
  }

  if (action === 'import_state') {
    let importedCookies = 0;
    if (Array.isArray(args.cookies)) {
      for (const c of args.cookies) {
        if (!c.name || c.value === '[REDACTED]') continue;
        await chrome.cookies
          .set({
            url: c.url || tabUrl,
            name: c.name,
            value: c.value,
            path: c.path || '/',
            secure: c.secure,
            httpOnly: c.httpOnly,
          })
          .catch(() => {});
        importedCookies++;
      }
    }
    if (Array.isArray(args.localStorage)) {
      await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        args: [args.localStorage],
        func: (entries) => {
          for (const [k, v] of entries) {
            if (v !== '[REDACTED]') localStorage.setItem(k, v);
          }
        },
      });
    }
    return { importedCookies, importedStorageCount: Array.isArray(args.localStorage) ? args.localStorage.length : 0 };
  }

  throw new Error(`Unknown storage_manager action: ${action}`);
}

export async function handleChromeContext(args = {}) {
  const action = args.action || 'list_all_tabs';
  const query = String(args.query || '').trim();
  const limit = Math.min(100, Math.max(1, Number(args.limit || 30)));

  if (action === 'list_all_tabs') {
    const tabs = await chrome.tabs.query({});
    const filtered = query
      ? tabs.filter(
          (t) =>
            (t.title || '').toLowerCase().includes(query.toLowerCase()) ||
            (t.url || '').toLowerCase().includes(query.toLowerCase())
        )
      : tabs;
    return {
      totalTabs: tabs.length,
      tabs: filtered.slice(0, limit).map((t) => ({
        tabId: t.id,
        windowId: t.windowId,
        groupId: t.groupId,
        active: Boolean(t.active),
        title: t.title || '',
        url: t.url || '',
      })),
    };
  }

  if (action === 'search_history') {
    const items = await chrome.history.search({
      text: query,
      maxResults: limit,
      startTime: typeof args.startTime === 'number' ? args.startTime : Date.now() - 7 * 24 * 3600 * 1000,
    });
    return {
      count: items.length,
      items: items.map((h) => ({
        title: h.title || '',
        url: h.url || '',
        visitCount: h.visitCount || 0,
        lastVisitTime: h.lastVisitTime ? new Date(h.lastVisitTime).toISOString() : '',
      })),
    };
  }

  if (action === 'search_bookmarks') {
    const items = query
      ? await chrome.bookmarks.search(query)
      : await chrome.bookmarks.getRecent(limit);
    return {
      count: Math.min(limit, items.length),
      bookmarks: items.slice(0, limit).map((b) => ({
        id: b.id,
        parentId: b.parentId,
        title: b.title || '',
        url: b.url || '',
      })),
    };
  }

  if (action === 'add_bookmark') {
    if (!args.title || !args.url) throw new Error('title and url are required for add_bookmark');
    const created = await chrome.bookmarks.create({
      parentId: args.parentId,
      title: args.title,
      url: args.url,
    });
    return { created };
  }

  if (action === 'delete_bookmark') {
    if (!args.bookmarkId) throw new Error('bookmarkId is required for delete_bookmark');
    await chrome.bookmarks.remove(String(args.bookmarkId));
    return { deleted: true, bookmarkId: args.bookmarkId };
  }

  if (action === 'search_downloads') {
    const items = await chrome.downloads.search({
      query: query ? [query] : undefined,
      limit,
      orderBy: ['-startTime'],
    });
    return {
      count: items.length,
      downloads: items.map((d) => ({
        id: d.id,
        filename: d.filename,
        url: d.url,
        state: d.state,
        fileSize: d.fileSize,
        startTime: d.startTime,
      })),
    };
  }

  if (action === 'list_extensions') {
    const manifest = chrome.runtime.getManifest();
    const selfInfo = {
      id: chrome.runtime.id,
      name: manifest.name,
      version: manifest.version,
      enabled: true,
      installType: 'development',
      self: true,
    };
    const hasMgmt = Boolean(
      chrome.permissions?.contains &&
        (await chrome.permissions.contains({ permissions: ['management'] }).catch(() => false))
    );
    if (!hasMgmt || !chrome.management?.getAll) {
      return {
        managementPermissionGranted: false,
        extensions: [selfInfo],
        note: 'Grant optional "Dev Extension Management" permission in Not Simple MCP Options -> Local Bridge to inspect or reload other unpacked extensions.',
      };
    }
    const all = await chrome.management.getAll();
    const filtered = all
      .filter((ext) => !args.unpackedOnly || ext.installType === 'development')
      .filter((ext) => !query || ext.name.toLowerCase().includes(query.toLowerCase()) || ext.id.includes(query))
      .map((ext) => ({
        id: ext.id,
        name: ext.name,
        version: ext.version,
        enabled: ext.enabled,
        installType: ext.installType,
        self: ext.id === chrome.runtime.id,
      }));
    return { managementPermissionGranted: true, count: filtered.length, extensions: filtered };
  }

  if (action === 'reload_extension') {
    const targetId = String(args.extensionId || 'self').trim();
    if (!targetId || targetId === 'self' || targetId === chrome.runtime.id) {
      setTimeout(() => {
        try {
          chrome.runtime.reload();
        } catch {}
      }, 150);
      return { status: 'reloading_self', extensionId: chrome.runtime.id };
    }

    const hasMgmt = Boolean(
      chrome.permissions?.contains &&
        (await chrome.permissions.contains({ permissions: ['management'] }).catch(() => false))
    );
    if (!hasMgmt || !chrome.management?.setEnabled) {
      throw new Error(
        'Optional "management" permission is not granted yet. Click "Enable Dev Extension Management" in Not Simple MCP Options -> Local Bridge first.'
      );
    }
    const info = await chrome.management.get(targetId);
    if (info.installType !== 'development') {
      throw new Error(`Extension '${info.name}' (${targetId}) is not an unpacked development extension.`);
    }
    await chrome.management.setEnabled(targetId, false);
    await new Promise((r) => setTimeout(r, 120));
    await chrome.management.setEnabled(targetId, true);
    return { status: 'reloaded', extensionId: targetId, name: info.name, version: info.version };
  }

  throw new Error(`Unknown chrome_context action: ${action}`);
}
