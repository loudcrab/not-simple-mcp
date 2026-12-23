type ElementBox =
  | { error: string }
  | {
      error?: undefined;
      x: number;
      y: number;
      viewportX: number;
      viewportY: number;
      width: number;
      height: number;
    };

export function measureElement(targetRef: string | null, sel: string | null, shouldIsolate: boolean): ElementBox {
  let el: Element | null | undefined;
  try {
    el = targetRef ? window.__nsmElementMap?.[targetRef]?.deref() : sel ? document.querySelector(sel) : null;
  } catch {
    return { error: `'${sel}' is not a valid CSS selector.` };
  }
  if (!el || !el.isConnected) return { error: `Element ${targetRef || sel} not found` };
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return { error: 'Element has zero width/height' };

  if (shouldIsolate) {
    const st = document.createElement('style');
    st.id = 'nsm-temp-isolate-bg';
    st.textContent = 'html, body { background: transparent !important; }';
    (document.head || document.documentElement).appendChild(st);
  }

  return {
    x: Math.max(0, r.left + window.scrollX),
    y: Math.max(0, r.top + window.scrollY),
    viewportX: Math.max(0, r.left),
    viewportY: Math.max(0, r.top),
    width: Math.ceil(r.width),
    height: Math.ceil(r.height),
  };
}

export function pixelRatio() {
  return window.devicePixelRatio;
}

export function dropIsolationStyle() {
  document.getElementById('nsm-temp-isolate-bg')?.remove();
}
