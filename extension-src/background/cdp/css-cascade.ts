import type { CdpSession } from './session.ts';

interface CssProperty {
  name: string;
  value?: string;
  text?: string;
  important?: boolean;
  implicit?: boolean;
  disabled?: boolean;
  parsedOk?: boolean;
}
interface CssRule {
  origin: string;
  styleSheetId?: string;
  selectorList?: { text?: string };
  media?: { text?: string }[];
  layers?: { name?: string }[];
  style?: { cssProperties?: CssProperty[]; range?: { startLine?: number } };
}
interface MatchedStyles {
  inlineStyle?: { cssProperties?: CssProperty[] };
  matchedCSSRules?: { rule?: CssRule }[];
}
interface PropertyReport {
  name: string;
  value: string | undefined;
  important: boolean | undefined;
  overloaded: boolean;
}

/** For the element with this mark, see `withMark`. */
export async function getCssCascadeForElement(session: CdpSession, tabId: number, mark: string) {
  await session.ensureAttached(tabId);
  await Promise.allSettled([
    session.sendCommand(tabId, 'DOM.enable', {}),
    session.sendCommand(tabId, 'CSS.enable', {}),
  ]);
  // Ensure DOM document tree is initialized in CDP before a node is asked for
  await session.sendCommand(tabId, 'DOM.getDocument', { depth: 1 }).catch(() => {});

  const { searchId, resultCount } = await session.sendCommand<{ searchId?: string; resultCount?: number }>(tabId, 'DOM.performSearch', { query: `[${mark}]` });
  try {
    if (!searchId || !resultCount) throw new Error('the debugger did not find the element.');
    // The shadow hosts around the element have the mark as well and come before it.
    const { nodeIds } = await session.sendCommand<{ nodeIds: number[] }>(tabId, 'DOM.getSearchResults', { searchId, fromIndex: resultCount - 1, toIndex: resultCount });
    const [nodeId] = nodeIds;

    const [matched, computedRes] = await Promise.all([
      session.sendCommand<MatchedStyles>(tabId, 'CSS.getMatchedStylesForNode', { nodeId }),
      session.sendCommand<{ computedStyle?: { name: string; value: string }[] }>(tabId, 'CSS.getComputedStyleForNode', { nodeId }),
    ]);

    const computedMap = new Map<string, string>();
    for (const p of computedRes?.computedStyle || []) {
      computedMap.set(p.name, p.value);
    }

    const resolvedVars: Record<string, string | null> = {};
    const winningProps = new Set<string>();
    const collectVars = (val = '') => {
      for (const m of String(val).matchAll(/var\(\s*(--[\w-]+)/g)) {
        const varName = m[1];
        if (!(varName in resolvedVars)) {
          resolvedVars[varName] = computedMap.get(varName) ?? null;
        }
      }
    };

    const inlineProps: PropertyReport[] = [];
    for (const p of matched?.inlineStyle?.cssProperties || []) {
      if (!p.name || p.disabled || p.parsedOk === false) continue;
      const propName = p.name.toLowerCase();
      collectVars(p.value);
      const isOverloaded = winningProps.has(propName) && !/!important/i.test(p.value || '');
      if (!isOverloaded) winningProps.add(propName);
      inlineProps.push({
        name: p.name,
        value: p.value,
        important: Boolean(p.important || /!important/i.test(p.value || '')),
        overloaded: isOverloaded,
      });
    }

    const rawRules = (matched?.matchedCSSRules || []).slice().reverse();
    const cascadeRules: object[] = [];
    for (const item of rawRules) {
      const rule = item?.rule;
      if (!rule || rule.origin === 'user-agent') continue;
      const selectorText = rule.selectorList?.text || '';
      const media = (rule.media || [])
        .map((m) => m.text)
        .filter(Boolean);
      const layers = (rule.layers || [])
        .map((l) => l.name)
        .filter(Boolean);
      const props: PropertyReport[] = [];
      for (const p of rule.style?.cssProperties || []) {
        if (!p.name || p.disabled || p.parsedOk === false) continue;
        // Skip internal longhand expansions without explicit text when shorthand already reported
        if (!p.text && p.implicit) continue;
        const propName = p.name.toLowerCase();
        collectVars(p.value);
        const imp = Boolean(p.important || /!important/i.test(p.text || p.value || ''));
        const overloaded = winningProps.has(propName) && !imp;
        if (!overloaded) winningProps.add(propName);
        props.push({
          name: p.name,
          value: p.value,
          important: imp || undefined,
          overloaded,
        });
      }
      if (props.length > 0) {
        cascadeRules.push({
          selector: selectorText,
          origin: rule.origin,
          styleSheetId: rule.styleSheetId || undefined,
          sourceLine:
            typeof rule.style?.range?.startLine === 'number'
              ? rule.style.range.startLine + 1
              : undefined,
          media: media.length ? media : undefined,
          layers: layers.length ? layers : undefined,
          properties: props.slice(0, 35),
          ...(props.length > 35 ? { truncated: `properties: the first 35 of ${props.length}` } : {}),
        });
      }
    }

    return {
      inlineStyle: inlineProps.length > 0 ? inlineProps : undefined,
      matchedRules: cascadeRules.slice(0, 30),
      ...(cascadeRules.length > 30 ? { truncated: `matchedRules: the first 30 of ${cascadeRules.length}` } : {}),
      resolvedCssVariables: Object.keys(resolvedVars).length > 0 ? resolvedVars : undefined,
    };
  } finally {
    if (searchId) await session.undo(tabId, 'DOM.discardSearchResults', { searchId });
  }
}
