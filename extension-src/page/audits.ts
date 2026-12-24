// Every export here runs inside the page through executeScript: it may use only its own arguments and page globals.

export function auditA11ySeo(limit: number) {
  type Rgb = { r: number; g: number; b: number; a: number };
  type Severity = 'critical' | 'serious' | 'moderate' | 'minor';
  const found: { severity: Severity; category: string; message: string; el: Element | null; tag: string | null }[] = [];
  /** Text whose contrast is not known, because of these colours or of a picture or a gradient behind it. */
  const contrastNotChecked: { elements: number; colors: string[]; overPicture?: number } = { elements: 0, colors: [] };
  let critical = 0;
  let serious = 0;
  let moderate = 0;
  let minor = 0;

  function assignRef(el: Element) {
    if (typeof window.__nsmGetOrAssignRef === 'function') {
      return window.__nsmGetOrAssignRef(el);
    }
    return null;
  }

  function addIssue(severity: Severity, category: string, message: string, el: Element | null = null) {
    if (severity === 'critical') critical++;
    else if (severity === 'serious') serious++;
    else if (severity === 'moderate') moderate++;
    else minor++;
    found.push({ severity, category, message, el, tag: el?.tagName?.toLowerCase() || null });
  }

  let pen: OffscreenCanvasRenderingContext2D | null = null;
  /** Chrome gives oklch(), lab() and color() back as they are written; painted on a canvas they become numbers. */
  function paint(color: string): Rgb | null {
    pen ??= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
    if (!pen) return null;
    // A colour the canvas does not know leaves the one before it.
    const before = '#010203';
    pen.fillStyle = before;
    pen.fillStyle = color;
    if (pen.fillStyle === before) return null;
    pen.clearRect(0, 0, 1, 1);
    pen.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
    return { r, g, b, a: a / 255 };
  }

  let unread = '';
  function readColor(str: string): Rgb | null {
    const m = str.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/);
    if (!m) {
      const painted = paint(str);
      if (!painted) unread = str;
      return painted;
    }
    return {
      r: Number(m[1]),
      g: Number(m[2]),
      b: Number(m[3]),
      a: m[4] !== undefined ? Number(m[4]) : 1,
    };
  }

  function relLuminance({ r, g, b }: Rgb) {
    const conv = (v: number) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * conv(r) + 0.7152 * conv(g) + 0.0722 * conv(b);
  }

  /** null: there is a picture or a colour that cannot be read behind the text. */
  function getEffectiveBg(el: Element): Rgb | null {
    let cur: Element | null = el;
    // A page can turn the way up into a circle.
    for (let depth = 0; cur?.nodeType === 1 && depth < 512; depth++) {
      const { backgroundColor, backgroundImage } = window.getComputedStyle(cur);
      if (backgroundImage && backgroundImage !== 'none') return null;
      const c = readColor(backgroundColor);
      if (!c || c.a > 0.15) return c;
      cur = cur.parentElement;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  }

  /** An element that cannot be read, as a form whose fields hide its own properties, does not end the audit. */
  function each<T extends Element>(elements: Iterable<T>, check: (el: T) => void) {
    for (const el of elements) {
      try {
        check(el);
      } catch {}
    }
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
  each(document.querySelectorAll('h1, h2, h3, h4, h5, h6'), (h) => {
    const lvl = Number(h.tagName[1]);
    if (lvl === 1) h1Count++;
    if (prevLevel > 0 && lvl - prevLevel > 1) {
      addIssue('moderate', 'a11y', `Skipped heading level <h${prevLevel}> -> <h${lvl}>`, h);
    }
    prevLevel = lvl;
  });
  if (h1Count === 0) addIssue('moderate', 'seo', 'No <h1> heading found on page');

  // 3. Images missing alt
  each(document.querySelectorAll('img'), (img) => {
    if (!img.hasAttribute('alt') && img.getAttribute('role') !== 'presentation') {
      const src = window.__nsmHideProtected?.(String(img.src)) ?? String(img.src);
      addIssue('serious', 'a11y', `Image missing alt attribute (src=${src.slice(0, 60)})`, img);
    }
  });

  // 4. Duplicate IDs
  const seenIds = new Set();
  each(document.querySelectorAll('[id]'), (el) => {
    // Not el.id: in a form that may be a field named "id".
    const id = el.getAttribute('id');
    if (id && seenIds.has(id)) {
      addIssue('moderate', 'a11y', `Duplicate DOM id="${id}"`, el);
    }
    seenIds.add(id);
  });

  // 5. Form inputs missing accessible label
  each(document.querySelectorAll<HTMLInputElement>('input:not([type="hidden"]), select, textarea'), (el) => {
    const hasLabel =
      Boolean(el.getAttribute('aria-label')) ||
      Boolean(el.getAttribute('aria-labelledby')) ||
      Boolean(el.getAttribute('placeholder')) ||
      Boolean(el.getAttribute('title')) ||
      // The browser itself names these two.
      ['submit', 'reset'].includes(el.type) ||
      (el.type === 'button' && Boolean(el.getAttribute('value'))) ||
      (el.type === 'image' && Boolean(el.getAttribute('alt'))) ||
      Boolean(el.closest('label')) ||
      (el.id && Boolean(document.querySelector(`label[for="${CSS.escape(el.id)}"]`)));
    if (!hasLabel) {
      addIssue('critical', 'a11y', `Form control <${el.tagName.toLowerCase()}> has no accessible label`, el);
    }
  });

  // 6. Interactive buttons/links without accessible name & tiny tap targets
  function isShown(el: Element) {
    const st = window.getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return st.display !== 'none' && st.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  }
  each(document.querySelectorAll<HTMLElement>('button, a, [role="button"]'), (el) => {
    if (!isShown(el)) return;
    const rect = el.getBoundingClientRect();
    const tag = el.tagName.toLowerCase();
    const text = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
    if (!text && !el.querySelector('img[alt]')) {
      addIssue('critical', 'a11y', `Empty interactive <${tag}> missing accessible text/aria-label`, el);
    }
    if (rect.width < 22 || rect.height < 22) {
      addIssue('minor', 'a11y', `Small tap target (${Math.round(rect.width)}x${Math.round(rect.height)}px < 24px)`, el);
    }
  });

  // 7. Contrast of every element that has text of its own
  const maxContrastChecks = 3000;
  const withText = new Set<Element>();
  const texts = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  while (withText.size < maxContrastChecks && texts.nextNode()) {
    const { data, parentElement } = texts.currentNode as Text;
    if (data.trim() && parentElement) withText.add(parentElement);
  }
  each(withText, (el) => {
    if (isShown(el)) {
      const st = window.getComputedStyle(el);
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').replace(/\s+/g, ' ').trim();
      const ownText = window.__nsmRedactText?.(el, own) ?? own;
      unread = '';
      const fg = readColor(st.color);
      const bg = getEffectiveBg(el);
      if (unread) {
        contrastNotChecked.elements++;
        if (!contrastNotChecked.colors.includes(unread) && contrastNotChecked.colors.length < 10) contrastNotChecked.colors.push(unread);
      } else if (!bg) {
        contrastNotChecked.elements++;
        contrastNotChecked.overPicture = (contrastNotChecked.overPicture ?? 0) + 1;
      }
      if (fg && bg && fg.a > 0.2) {
        const l1 = relLuminance(fg);
        const l2 = relLuminance(bg);
        const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        const fontSize = parseFloat(st.fontSize) || 14;
        // 18 and 14 points in CSS pixels.
        const isLarge = fontSize >= 24 || (fontSize >= 18.66 && parseInt(st.fontWeight, 10) >= 700);
        const minRatio = isLarge ? 3.0 : 4.5;
        if (ratio < minRatio) {
          addIssue(
            'serious',
            'contrast',
            `Low contrast ratio ${ratio.toFixed(2)}:1 (expected >= ${minRatio}:1) on "${ownText.slice(0, 35)}"`,
            el
          );
        }
      }
    }
  });

  if (withText.size === maxContrastChecks) {
    addIssue('minor', 'contrast', `Contrast was checked for the first ${maxContrastChecks} elements with text only`);
  }

  const penalty = critical * 12 + serious * 6 + moderate * 3 + minor * 1;
  const a11yScore = Math.max(0, 100 - penalty);

  const order = ['critical', 'serious', 'moderate', 'minor'];
  const issues = found
    .sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity))
    .slice(0, limit)
    .map(({ el, tag, ...issue }) => ({ ...issue, ref: el && assignRef(el), tag }));

  return {
    url: location.href,
    a11yScore,
    summary: { critical, serious, moderate, minor, totalIssues: critical + serious + moderate + minor },
    seo: {
      titleLength: (document.title || '').length,
      hasDescription: Boolean(metaDesc),
      canonical: document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href || '',
      h1Count,
      hasOgImage: Boolean(document.querySelector('meta[property="og:image"]')),
    },
    ...(contrastNotChecked.elements ? { contrastNotChecked } : {}),
    issues,
  };
}

/** Performance entries and fields lib.dom does not describe. */
type ResourceTiming = PerformanceResourceTiming & { renderBlockingStatus?: string };
interface LayoutShiftEntry extends PerformanceEntry {
  hadRecentInput?: boolean;
  value?: number;
  sources?: { node?: Element | null }[];
}
interface LargestContentfulPaintEntry extends PerformanceEntry {
  url?: string;
  size?: number;
  element?: Element | null;
}
interface LongAnimationFrameEntry extends PerformanceEntry {
  blockingDuration?: number;
  scripts?: { invoker?: string; sourceURL?: string; sourceFunctionName?: string; duration?: number }[];
}

export function readWebVitals() {
  const nav = (performance.getEntriesByType('navigation') as PerformanceNavigationTiming[])[0];
  const paints: Record<string, number> = {};
  performance.getEntriesByType('paint').forEach((p) => {
    paints[p.name] = Math.round(p.startTime);
  });
  const resources = (performance.getEntriesByType('resource') as ResourceTiming[])
    .map((r) => ({
      name: (window.__nsmHideProtected?.(r.name) ?? r.name).slice(0, 140),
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
    totalResources: performance.getEntriesByType('resource').length,
    slowestResources: resources,
  };
}

export function readPerformanceInsights() {
  const assignRef = (el: Element) =>
    el && typeof window.__nsmGetOrAssignRef === 'function' ? window.__nsmGetOrAssignRef(el) : null;

  const describeEl = (el?: Element | null) => {
    if (!el || !el.tagName) return null;
    let sel = el.tagName.toLowerCase();
    const id = el.getAttribute?.('id');
    if (id) sel += `#${id}`;
    else if (typeof el.className === 'string' && el.className.trim()) {
      sel += '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.');
    }
    const raw = String((el as HTMLElement).innerText || el.getAttribute?.('alt') || '');
    return {
      ref: assignRef(el),
      selector: sel,
      text: (window.__nsmRedactText?.(el, raw) ?? raw).replace(/\s+/g, ' ').trim().slice(0, 80),
    };
  };

  /** Chrome keeps these entries for observers only: performance.getEntriesByType answers with an empty list. */
  const buffered = (type: string) => {
    try {
      const observer = new PerformanceObserver(() => {});
      observer.observe({ type, buffered: true });
      const entries = observer.takeRecords();
      observer.disconnect();
      return entries;
    } catch {
      return [];
    }
  };

  const nav = (performance.getEntriesByType('navigation') as PerformanceNavigationTiming[])[0];
  const ttfbMs = nav ? Math.max(0, Math.round(nav.responseStart - nav.requestStart)) : 0;

  // 1. LCP Culprit Breakdown
  let lcpCulprit = null;
  try {
    const lcpEntries = buffered('largest-contentful-paint') as LargestContentfulPaintEntry[];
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
  const clsByNode = new Map<
    Element | 'anonymous',
    { score: number; count: number; element: ReturnType<typeof describeEl> }
  >();
  // CLS is the worst burst of shifts: at most 5 seconds long, without a pause of a second.
  let totalCls = 0;
  let burst = { score: 0, start: 0, last: -Infinity };
  try {
    for (const entry of buffered('layout-shift') as LayoutShiftEntry[]) {
      if (entry.hadRecentInput) continue;
      if (entry.startTime - burst.last >= 1000 || entry.startTime - burst.start >= 5000) {
        burst = { score: 0, start: entry.startTime, last: entry.startTime };
      }
      burst.score += entry.value || 0;
      burst.last = entry.startTime;
      totalCls = Math.max(totalCls, burst.score);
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
  const longFrames: { durationMs: number; startTimeMs: number; [detail: string]: unknown }[] = [];
  try {
    for (const loaf of performance.getEntriesByType('long-animation-frame') as LongAnimationFrameEntry[]) {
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
      for (const lt of buffered('longtask')) {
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
  const renderBlockingResources = (performance.getEntriesByType('resource') as ResourceTiming[])
    .filter((r) => r.renderBlockingStatus === 'blocking')
    .map((r) => ({
      url: (window.__nsmHideProtected?.(r.name) ?? r.name).slice(0, 160),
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
  if (!lcpCulprit) {
    recommendations.push('LCP is not known: Chrome measures it only while the page is visible during its load. Show the tab, reload it and measure again.');
  }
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
}

/** `mark` stays on the element, see `withMark`. */
export function describeElement(targetRef: string | null, sel: string | null, mark: string) {
  let el: HTMLElement | null | undefined = null;
  if (targetRef && window.__nsmElementMap?.[targetRef]) {
    el = window.__nsmElementMap[targetRef].deref() as HTMLElement | undefined;
  } else if (sel) {
    try {
      el = document.querySelector<HTMLElement>(sel);
    } catch {
      return { error: `'${sel}' is not a valid CSS selector.` };
    }
  }
  if (!el || !el.isConnected) {
    return { error: `Element ${targetRef || sel} not found or detached` };
  }

  const assignedRef =
    targetRef || (typeof window.__nsmGetOrAssignRef === 'function' ? window.__nsmGetOrAssignRef(el) : null);
  const st = window.getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  const attrs: Record<string, string> = {};
  const secret = Boolean(window.__nsmIsSensitive?.(el));
  // Array.from and String: in a form these may be fields named "attributes" or "innerText".
  for (const a of Array.from(el.attributes)) {
    attrs[a.name] = secret && a.name === 'value' ? '[REDACTED]' : (window.__nsmHideProtected?.(a.value) ?? a.value).slice(0, 120);
  }
  const rawText = String(el.innerText || el.textContent || '');

  const pathParts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur.nodeType === 1 && pathParts.length < 6) {
    let part = cur.tagName.toLowerCase();
    // Not cur.id: in a form that may be a field named "id".
    const id = cur.getAttribute('id');
    if (id) part += `#${id}`;
    else if (cur.className && typeof cur.className === 'string') {
      const cls = cur.className.trim().split(/\s+/).slice(0, 2).join('.');
      if (cls) part += `.${cls}`;
    }
    pathParts.unshift(part);
    cur = cur.parentElement;
  }

  window.__nsmMark?.(el, mark);
  return {
    secret: window.__nsmSecretFor?.(el) ?? { isField: true, texts: [] },
    ref: assignedRef,
    tagName: el.tagName.toLowerCase(),
    domPath: pathParts.join(' > '),
    attributes: attrs,
    textPreview: (window.__nsmRedactText?.(el, rawText) ?? rawText).trim().slice(0, 200),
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
  };
}

export function drawElementBadges(act: string, limit: number) {
  const EXISTING_ID = 'nsm-som-overlay';
  const old = document.getElementById(EXISTING_ID);
  if (old) old.remove();
  if (act === 'clear') return { status: 'cleared', count: 0, elements: [] };

  const overlay = document.createElement('div');
  overlay.id = EXISTING_ID;
  overlay.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483644;';
  const sr = overlay.attachShadow({ mode: 'closed' });

  const interactive = Array.from(
    document.querySelectorAll<HTMLElement>(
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

    const raw = String(el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '');
    legend.push({
      index: idx,
      ref,
      tag: el.tagName.toLowerCase(),
      name: (window.__nsmRedactText?.(el, raw) ?? raw)
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80),
      rect: { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) },
    });
  }

  document.documentElement.appendChild(overlay);
  return { status: 'annotated', count: legend.length, elements: legend };
}

export function accessStorage(
  act: string,
  sType: 'localStorage' | 'sessionStorage',
  k: string | null,
  val: string | number | boolean | null,
  maxChars: number
) {
  const store = window[sType];
  if (act === 'set_storage') {
    store.setItem(k as string, String(val ?? ''));
    return { set: true, key: k };
  }
  if (act === 'remove_storage') {
    if (store.getItem(k as string) === null) return { error: `There is no key '${k}' in ${sType}` };
    store.removeItem(k as string);
    return { removed: true, key: k };
  }
  if (act === 'clear_storage') {
    store.clear();
    return { cleared: true, storageType: sType };
  }
  const items: Record<string, string> = {};
  const truncated: Record<string, number> = {};
  for (let i = 0; i < store.length; i++) {
    const itemKey = store.key(i) ?? '';
    if (k && itemKey !== k) continue;
    const value = store.getItem(itemKey) || '';
    // The caller hides secrets in it and then shows half of this: a secret that is cut in two is known by its beginning.
    items[itemKey] = value.slice(0, 2 * maxChars);
    if (value.length > maxChars) truncated[itemKey] = value.length;
  }
  return { storageType: sType, count: Object.keys(items).length, items, truncated };
}

export function readLocalStorage() {
  return { origin: location.origin, localStorage: Object.entries(localStorage) as [string, string][] };
}

export function writeLocalStorage(entries: [string, string][]) {
  for (const [k, v] of entries) localStorage.setItem(k, v);
  return true;
}
