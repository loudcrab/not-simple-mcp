// Not Simple MCP: the page tree, the refs of elements and the check of what lies over them.
// Runs in the isolated world: scripts of the page see none of it and cannot take its place.
import { focusedElement } from '../shared/focus.ts';
import { labelsIn, textWithout } from '../shared/labels.ts';
import { hideProtected, isMaskedByStyle, isSensitiveField, REDACTED, redactText, secretTexts } from '../shared/sensitive.ts';
import { pageShadowRootOf } from '../shared/shadow-root.ts';

(function () {
  if (!window.__nsmElementMap) {
    window.__nsmElementMap = {};
  }
  if (!window.__nsmElementReverseMap) {
    window.__nsmElementReverseMap = new WeakMap();
  }
  if (typeof window.__nsmRefCounter !== 'number') {
    // Every document counts from its own place, so a ref of the previous page does not point at something on this one.
    window.__nsmRefCounter = 100_000 + Math.floor(Math.random() * 900_000);
  }

  // A field named "id" or "children" takes the place of that property of its form.
  const idOf = (el: Element) => (typeof el.id === 'string' ? el.id : el.getAttribute('id') || '');
  const childrenOf = (el: Element): HTMLCollection => (el.tagName === 'FORM' ? Reflect.get(Element.prototype, 'children', el) : el.children);
  const childNodesOf = (el: Element): NodeListOf<ChildNode> => (el.tagName === 'FORM' ? Reflect.get(Node.prototype, 'childNodes', el) : el.childNodes);
  const matches = (el: Element, selector: string) => Element.prototype.matches.call(el, selector);

  /** The element and everything it is in. A page can turn the way up into a circle. */
  function* upFrom<T extends Element>(el: T): Generator<T> {
    let cur: Element | null = el;
    for (let n = 0; cur?.nodeType === 1 && n < 512; n++) {
      yield cur as T;
      cur = cur.parentElement;
    }
  }

  /** The element and everything it is drawn in, through slots and out of shadow roots. */
  function* drawnAround(el: Element): Generator<Element> {
    let cur: Element | null = el;
    for (let n = 0; cur?.nodeType === 1 && n < 512; n++) {
      yield cur;
      const parent: Element | null = cur.parentElement;
      const slotName: string = cur.getAttribute('slot') ?? '';
      // A closed root keeps its slots to itself.
      const slots: HTMLSlotElement[] = parent ? [...(pageShadowRootOf(parent)?.querySelectorAll('slot') ?? [])] : [];
      const slot: Element | undefined = slots.find(({ name }) => name === slotName);
      cur = cur.assignedSlot ?? slot ?? parent ?? (cur.getRootNode() as Partial<ShadowRoot>).host ?? null;
    }
  }

  /** The text of the label a person reads next to a control, without the text of the control itself. */
  function labelTextOf(el: Element): string {
    const labels = labelsIn(el.getRootNode?.() ?? document);
    const id = idOf(el);
    const found = labels.get(el) ?? (labels.get(id) ?? labelsIn(document).get(id))?.slice(0, 1) ?? [];
    return found.map(ownText).filter(Boolean).join(' ');
  }

  function ownText(label: Element): string {
    const plain = textWithout(label, 'input, select, textarea, button, a').replace(/\s+/g, ' ').trim();
    const full = textWithout(label, 'input, select, textarea, button').replace(/\s+/g, ' ').trim();
    const text = plain && full.toLowerCase() === `${plain} ${plain}`.toLowerCase() ? plain : full;
    return redactText(label, text);
  }

  /** The text of the elements aria-labelledby names. */
  function labelledByText(el: Element): string {
    const ids = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
    if (ids.length === 0) return '';
    const root = el.getRootNode() as Document | ShadowRoot;
    return ids
      .map((id) => root.getElementById?.(id))
      .map((source) => (source ? redactText(source, source.textContent || '').replace(/\s+/g, ' ').trim() : ''))
      .filter(Boolean)
      .join(' ');
  }

  /** What is visible of the layout: a pinch-zoomed page shows a part of it, and agents count from the corner of that part. */
  function visibleArea() {
    const seen = window.visualViewport;
    return seen
      ? { x: seen.offsetLeft, y: seen.offsetTop, width: seen.width, height: seen.height }
      : { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
  }

  /** Frames a person can see. Nothing here reads into them. */
  window.__nsmFrames = () =>
    [...document.querySelectorAll<HTMLIFrameElement>('iframe, frame')]
      .filter((frame) => isVisible(frame) && frame.offsetWidth > 1 && frame.offsetHeight > 1)
      .map((frame) => (/^https?:/.test(frame.src) ? hideProtected(frame.src.replace(/[?#].*$/, '')).slice(0, 100) : 'a frame without an address'));

  /** The box an element is drawn in, or null. innerText of what is not drawn is all of its text. */
  function boxOf(el: Element): Element | null {
    for (const up of upFrom(el)) {
      const { display } = window.getComputedStyle(up);
      if (display === 'none') return null;
      // It has no box itself, so the one around it tells.
      if (display === 'contents') continue;
      const { offsetWidth, offsetHeight } = up as HTMLElement;
      const hasBox = offsetWidth > 0 || offsetHeight > 0 || up.getClientRects().length > 0;
      // What is in a closed <details> keeps its box.
      return hasBox && up.checkVisibility?.() !== false ? up : null;
    }
    const { host } = el.getRootNode() as Partial<ShadowRoot>;
    return host ? boxOf(host) : null;
  }

  /** Something of it is on the page. */
  function isDrawn(el: Element): boolean {
    const box = boxOf(el);
    return Boolean(box) && window.getComputedStyle(box as Element).opacity !== '0';
  }

  /** The shadow roots in `root` and of itself, each before those inside it. */
  function* shadowRootsIn(root: Document | ShadowRoot | Element): Generator<ShadowRoot> {
    const own = root.nodeType === Node.ELEMENT_NODE ? [root as Element] : [];
    for (const el of [...own, ...root.querySelectorAll('*')]) {
      const shadow = pageShadowRootOf(el);
      if (!shadow) continue;
      yield shadow;
      yield* shadowRootsIn(shadow);
    }
  }
  window.__nsmShadowRoots = () => [...shadowRootsIn(document)];

  const drawnIn = (root: ShadowRoot) => {
    const isTextSeen = isDrawn(root.host) && window.getComputedStyle(root.host).visibility === 'visible';
    return [...root.childNodes].filter((node) => (node.nodeType === Node.ELEMENT_NODE ? isDrawn(node as Element) : node.nodeType === Node.TEXT_NODE && isTextSeen));
  };

  window.__nsmTexts = (el) => {
    const isHiddenPage = el === document.body && !boxOf(el);
    const inShadow = [...shadowRootsIn(el)].flatMap((root) =>
      drawnIn(root).map((node): [Element, string] => (node.nodeType === Node.TEXT_NODE ? [root.host, (node as Text).data] : [node as Element, (node as HTMLElement).innerText || '']))
    );
    // A document that is not HTML has no innerText.
    return [[el, isHiddenPage ? '' : (el.innerText ?? el.textContent ?? '')] as [Element, string], ...inShadow].filter(([, text]) => text.trim());
  };
  window.__nsmTextOf = (el, texts = window.__nsmTexts(el)) => texts.map(([from, text]) => redactText(from, text)).join('\n');

  window.__nsmDrawnNodes = (el) => {
    const inSlot = el.tagName === 'SLOT' ? (el as HTMLSlotElement).assignedNodes() : [];
    if (inSlot.length) return inSlot;
    const shadow = pageShadowRootOf(el);
    return shadow ? drawnIn(shadow) : [...childNodesOf(el)];
  };

  window.__nsmMainPart = () => {
    // Articles inside an article are its comments. Several others are a list of them: the first one is not the page.
    const articles = [...document.querySelectorAll('article')].filter((el) => !el.parentElement?.closest('article'));
    const shown = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].find(boxOf);
    return (
      (articles.length === 1 && boxOf(articles[0]) && articles[0]) ||
      shown('main') ||
      shown('[role="main"]') ||
      document.body ||
      document.documentElement
    );
  };

  window.__nsmFocused = focusedElement;
  window.__nsmIsSensitive = isSensitiveField;
  window.__nsmRedactText = redactText;
  window.__nsmHideProtected = hideProtected;

  function getOrAssignRef(el: Element): string {
    const existing = window.__nsmElementReverseMap.get(el);
    if (existing) {
      window.__nsmElementMap[existing] = new WeakRef(el);
      return existing;
    }
    const ref = `ref_${++window.__nsmRefCounter}`;
    window.__nsmElementMap[ref] = new WeakRef(el);
    window.__nsmElementReverseMap.set(el, ref);
    return ref;
  }
  const notHere = (ref: string) =>
    `${ref} is not on this page: a ref belongs to the page it was read from. Call read_page or find again and use the new ref.`;
  window.__nsmGetOrAssignRef = (el) => (el && typeof el === 'object' ? getOrAssignRef(el) : null);

  window.__nsmMark = (el, mark) => {
    const marked: Element[] = [];
    for (let cur: Element | null = el; cur; cur = (cur.getRootNode() as Partial<ShadowRoot>).host ?? null) {
      cur.setAttribute(mark, '');
      marked.push(cur);
    }
    (window.__nsmMarks ??= new Map()).set(mark, marked);
  };

  function getRole(el: Element): string {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    if (/^(?:true|plaintext-only|)$/.test(el.getAttribute('contenteditable') ?? 'no')) return 'textbox';
    const tag = el.tagName.toLowerCase();
    const roleMap: Record<string, string> = {
      a: 'link',
      button: 'button',
      input: (() => {
        const t = (el.getAttribute('type') || 'text').toLowerCase();
        if (t === 'submit' || t === 'button' || t === 'reset' || t === 'image') return 'button';
        if (t === 'checkbox') return 'checkbox';
        if (t === 'radio') return 'radio';
        if (t === 'range') return 'slider';
        if (t === 'search') return 'searchbox';
        return 'textbox';
      })(),
      select: 'combobox',
      textarea: 'textbox',
      img: 'img',
      h1: 'heading',
      h2: 'heading',
      h3: 'heading',
      h4: 'heading',
      h5: 'heading',
      h6: 'heading',
      ul: 'list',
      ol: 'list',
      li: 'listitem',
      nav: 'navigation',
      main: 'main',
      header: 'banner',
      footer: 'contentinfo',
      aside: 'complementary',
      form: 'form',
      table: 'table',
      tr: 'row',
      td: 'cell',
      th: 'columnheader',
      dialog: 'dialog',
      details: 'group',
      summary: 'button',
      option: 'option',
    };
    return roleMap[tag] || 'generic';
  }

  /** The parts of a page a person would name, by tag and by role. */
  const PLACES = new Map(
    Object.entries({
      dialog: ['dialog', 'alertdialog'],
      menu: ['nav', 'navigation', 'menu', 'menubar'],
      form: ['form', 'search'],
      header: ['header', 'banner'],
      footer: ['footer', 'contentinfo'],
    }).flatMap(([place, names]) => names.map((name) => [name, place] as const))
  );
  const placeOf = (el: Element) => PLACES.get((el.getAttribute('role') || el.tagName).toLowerCase());

  /** Nobody can use what is in it: switched off, or a copy for the eyes alone. */
  const SHUT = '[inert], [aria-hidden="true"]';

  /** Squeezed to nothing with all that is in it, like a closed menu. A picture and a field hold nothing that could be cut off. */
  function isSqueezed(el: Element): boolean {
    const { offsetWidth, offsetHeight } = el as Partial<HTMLElement>;
    if ((offsetWidth !== 0 && offsetHeight !== 0) || el.tagName === 'INPUT') return false;
    const { display, overflowX, overflowY } = window.getComputedStyle(el);
    // These two have no box that could cut anything off.
    if (display === 'inline' || display === 'contents') return false;
    return (offsetHeight === 0 && overflowY !== 'visible') || (offsetWidth === 0 && overflowX !== 'visible');
  }

  /** What floats does not have to lie in the box around it. */
  function floatsOutOf(box: Element, el: Element): boolean {
    const { position } = window.getComputedStyle(el);
    return position === 'fixed' || (position === 'absolute' && window.getComputedStyle(box).position === 'static');
  }

  /** What lies past the edge of a box that scrolls in itself can be scrolled to. Nothing scrolls what is fixed to the window. */
  function scrollsInItself(el: Element, side: 'X' | 'Y', beforeStart = false): boolean {
    for (const box of drawnAround(el)) {
      // The page itself, and a body that scrolls as the page does.
      if (box === document.documentElement || (box === document.body && window.getComputedStyle(document.documentElement)[`overflow${side}`] === 'visible')) return false;
      const style = window.getComputedStyle(box);
      const isLonger = side === 'X' ? box.scrollWidth > box.clientWidth : box.scrollHeight > box.clientHeight;
      const canScrollBack = !beforeStart || (side === 'Y' ? box.scrollTop > 0 : box.scrollLeft > 0 || style.direction === 'rtl');
      if (box !== el && isLonger && canScrollBack && /auto|scroll/.test(style[`overflow${side}`])) return true;
      if (style.position === 'fixed') return false;
    }
    return false;
  }

  /** Where the page begins and ends sideways: one that is read from right to left goes on to the left. */
  function pageEdges() {
    const { clientWidth, scrollWidth } = document.documentElement;
    const isRtl = [document.documentElement, document.body].some((el) => el && window.getComputedStyle(el).direction === 'rtl');
    return { left: isRtl ? Math.min(0, clientWidth - scrollWidth) : 0, right: Math.max(window.innerWidth, scrollWidth) };
  }

  const isModal = (el: Element) => el.getAttribute('aria-modal') === 'true' || (el.tagName === 'DIALOG' && matches(el, ':modal'));

  const NAMED_BY_CONTENT = ['button', 'a', 'summary', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'option'];
  const ROLES_NAMED_BY_CONTENT = [
    'button', 'link', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'checkbox', 'radio', 'switch', 'heading',
  ];

  const getLabel = (el: Element) => hideProtected(readLabel(el));

  /** Normalized name of an element as find and smart_act know it. */
  function itemNameOf(el: Element, label = getLabel(el)): string {
    const sensitive = isSensitiveField(el);
    const isNamed = !sensitive || ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && !(el.value && label.includes(el.value)));
    return isNamed ? label.replace(/\s+/g, ' ').slice(0, 100) : '';
  }
  window.__nsmElementName = (el) => itemNameOf(el);

  /** A field without a name is told by its place among the others. */
  window.__nsmFieldName = (el) => {
    const attrs = ['placeholder', 'title', 'name'].map((attr) => el.getAttribute(attr)?.trim());
    const name = labelledByText(el) || el.getAttribute('aria-label')?.trim() || labelTextOf(el) || attrs.find(Boolean) || idOf(el);
    if (name) return hideProtected(name).replace(/\s+/g, ' ');
    const others = (el.getRootNode() as Document | ShadowRoot).querySelectorAll('input, textarea, select, [contenteditable]');
    return `<${el.tagName.toLowerCase()}> ${[...others].indexOf(el) + 1}`;
  };

  function contentTextOf(el: Element): string {
    if (!el.querySelector('slot')) return redactText(el, (el as HTMLElement).innerText || el.textContent || '');
    const read = (node: Node): string => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent || '';
      if (node.nodeType !== Node.ELEMENT_NODE) return '';
      const child = node as Element;
      if (child.tagName === 'SLOT') {
        const assigned = (child as HTMLSlotElement).assignedNodes?.({ flatten: true }) ?? [];
        return (assigned.length ? assigned : [...child.childNodes]).map(read).join('');
      }
      const st = window.getComputedStyle(child);
      if (st.display === 'none' || st.visibility === 'hidden') return '';
      return child.querySelector('slot')
        ? [...child.childNodes].map(read).join('')
        : redactText(child, (child as HTMLElement).innerText || child.textContent || '');
    };
    return redactText(el, [...childNodesOf(el)].map(read).join(''));
  }

  function readLabel(el: Element): string {
    const tag = el.tagName.toLowerCase();
    const type = tag === 'input' ? (el.getAttribute('type') || '').toLowerCase() : '';
    const isButton = tag === 'button' || type === 'button' || type === 'submit' || type === 'reset' || type === 'image';
    const named = labelledByText(el) || el.getAttribute('aria-label')?.trim() || (!isButton && labelTextOf(el));
    if (named) return named;
    const alt = el.getAttribute('alt')?.trim();
    if (alt) return alt;
    const drawn = tag === 'svg' && el.querySelector(':scope > title')?.textContent?.trim();
    if (drawn) return drawn;
    const caption = type && isButton && el.getAttribute('value')?.trim();
    if (caption) return caption;
    if (tag === 'label') return ownText(el).slice(0, 140);
    if (NAMED_BY_CONTENT.includes(tag) || ROLES_NAMED_BY_CONTENT.includes(el.getAttribute('role') || '')) {
      const txt = contentTextOf(el).trim().replace(/\s+/g, ' ');
      if (txt) return txt.slice(0, 140);
    }
    // What is chosen in a list or written in a textarea is its value, not its name.
    if (tag !== 'select' && tag !== 'textarea') {
      let directText = '';
      for (const node of childNodesOf(el)) {
        if (node.nodeType === Node.TEXT_NODE) {
          directText += node.textContent;
        }
      }
      if (directText.trim()) return isSensitiveField(el) ? REDACTED : hideProtected(directText.trim()).slice(0, 120);
    }
    for (const attr of ['placeholder', 'title']) {
      const text = el.getAttribute(attr)?.trim();
      if (text) return text;
    }
    return '';
  }

  /** What a person sees about the state of a control: a switched-off one looks different from one that can be used. */
  function statesOf(el: Element): string[] {
    const states: string[] = [];
    if (matches(el, ':disabled') || el.getAttribute('aria-disabled') === 'true') states.push('disabled');
    if ((el as HTMLInputElement).readOnly === true || el.getAttribute('aria-readonly') === 'true') states.push('readonly');
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
      states.push(`checked=${el.indeterminate ? 'mixed' : el.checked}`);
    }
    if (el.tagName.toLowerCase() === 'details') states.push(`expanded=${(el as HTMLDetailsElement).open}`);
    for (const name of ['checked', 'expanded', 'pressed', 'selected']) {
      const value = el.getAttribute(`aria-${name}`);
      if (value) states.push(`${name}=${value}`);
    }
    return states;
  }

  function isVisible(el: Element) {
    const style = window.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.opacity === '0'
    ) {
      return false;
    }
    const { offsetWidth, offsetHeight } = el as HTMLElement;
    return offsetWidth > 0 || offsetHeight > 0 || el.getClientRects().length > 0;
  }

  function visibleLabelOf(el: Element): Element | undefined {
    if (!matches(el, 'input[type="checkbox"], input[type="radio"]')) return undefined;
    const labels = labelsIn(el.getRootNode());
    const id = idOf(el);
    const found = labels.get(el) ?? (id ? labels.get(id) ?? labelsIn(document).get(id) : undefined);
    return found?.find(isVisible);
  }

  /** The page draws something of its own under a control nobody sees, or shows it when the pointer comes. It takes the click either way. */
  function isTransparentControl(el: Element): boolean {
    const { opacity, display, visibility, pointerEvents } = window.getComputedStyle(el);
    if (opacity !== '0' || display === 'none' || visibility !== 'visible' || !isInteractive(el)) return false;
    const isBox = matches(el, 'input[type="checkbox"], input[type="radio"]');
    if (isBox && visibleLabelOf(el)) return true;
    const { offsetWidth, offsetHeight } = el as HTMLElement;
    if (isBox && offsetWidth >= 1 && offsetHeight >= 1 && pointerEvents !== 'none' && getLabel(el)) return true;
    return offsetWidth > 1 && offsetHeight > 1 && pointerEvents !== 'none';
  }

  const FIELDS = 'input:not([type="hidden"]), select, textarea';

  /** A transparent field over what the page draws for it. A click on the drawing is a click on the field. */
  function isDrawingOf(field: Element, drawn: Element): boolean {
    if (!matches(field, FIELDS) || window.getComputedStyle(field).opacity !== '0' || getRole(drawn) === 'link') return false;
    const label = field.closest('label');
    const [over, under] = [field.getBoundingClientRect(), middleOf(drawn)];
    const isOver = under.x >= over.left && under.x <= over.right && under.y >= over.top && under.y <= over.bottom;
    const box = label ?? field.parentElement;
    if (!box?.contains(drawn) || !(isOver || label)) return false;
    if (getLabel(field) === getLabel(drawn)) return true;
    // Not one field over a whole form.
    return ![...box.querySelectorAll(`a, button, ${FIELDS}, [role], [tabindex]`)].some((el) => el !== field && !el.contains(drawn) && !drawn.contains(el));
  }

  const isClickableAttr = (el: Element) =>
    el.hasAttribute('onclick') || (el.hasAttribute('tabindex') && /^\+?\d+$/.test((el.getAttribute('tabindex') ?? '').trim()));

  function isInteractive(el: Element) {
    const tag = el.tagName.toLowerCase();
    if (
      ['a', 'button', 'input', 'select', 'textarea', 'details', 'summary', 'option'].includes(
        tag
      )
    ) {
      return true;
    }
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (
      [
        'button',
        'link',
        'textbox',
        'checkbox',
        'radio',
        'combobox',
        'menuitem',
        'tab',
        'switch',
        'slider',
        'searchbox',
        'option',
      ].includes(role)
    ) {
      return true;
    }
    if (el.getAttribute('onclick') !== null || el.getAttribute('tabindex') !== null) {
      return true;
    }
    if (el.getAttribute('contenteditable') === 'true') {
      return true;
    }
    return false;
  }

  /** Most icons are decoration, or repeat the name of the button around them. */
  function saysMoreThanItsControl(svg: Element) {
    const role = svg.getAttribute('role');
    if ((!role && !svg.getAttribute('aria-label')) || role === 'presentation' || role === 'none' || (!getLabel(svg) && !isInteractive(svg))) return false;
    const control = svg.parentElement?.closest('a, button, [role="button"], [role="link"]');
    return !control || !getLabel(control);
  }

  function isLandmarkOrSemantic(el: Element) {
    const tag = el.tagName.toLowerCase();
    if (
      [
        'h1',
        'h2',
        'h3',
        'h4',
        'h5',
        'h6',
        'nav',
        'main',
        'header',
        'footer',
        'section',
        'article',
        'aside',
        'form',
        'table',
        'ul',
        'ol',
        'li',
        'img',
        'label',
        'p',
        'dialog',
      ].includes(tag)
    ) {
      return true;
    }
    return el.getAttribute('role') !== null || Boolean(getLabel(el));
  }

  type AroundText = Pick<NsmFindItem, 'containerText' | 'containerMarkup'>;

  function textIn(container: Element): AroundText {
    const squeezed = (text: string) => text.trim().replace(/\s+/g, ' ');
    const markup = squeezed(container.textContent || '');
    if (markup.length >= 220) return { containerText: '' };
    const drawn = squeezed((container as HTMLElement).innerText ?? markup);
    // In one go, because it takes time to find what the page masks. No line break is left in either text.
    const [containerText, containerMarkup] = redactText(container, `${drawn}\n${markup}`).split('\n');
    return containerMarkup === containerText ? { containerText } : { containerText, containerMarkup };
  }

  /** Many elements lie in one container: `containerTexts` keeps what was read of it. */
  function extractFindMetadata(el: Element, containerTexts: Map<Element, AroundText>) {
    const wrapper = el.closest('label');
    const labelText = labelTextOf(el) || (wrapper && wrapper !== el ? ownText(wrapper) : '');
    const container = el.closest('li, tr, [role="listitem"], [role="row"], fieldset, article, section');
    let around: AroundText = { containerText: '' };
    if (container && container !== el) {
      around = containerTexts.get(container) ?? textIn(container);
      containerTexts.set(container, around);
    }
    const testId =
      el.getAttribute('data-testid') ||
      el.getAttribute('data-test-id') ||
      el.getAttribute('data-cy') ||
      el.getAttribute('data-qa') ||
      '';
    return {
      placeholder: el.getAttribute('placeholder') || '',
      ariaLabel: el.getAttribute('aria-label') || '',
      labelText,
      title: el.getAttribute('title') || '',
      alt: el.getAttribute('alt') || '',
      ...around,
      idAttr: idOf(el) || el.getAttribute('name') || '',
      testId,
      tag: el.tagName.toLowerCase(),
    };
  }

  // Components keep what the page masks in their props, at any depth and under any name.
  window.__nsmSecretFor = (el) => {
    const fields = [el, ...document.querySelectorAll('input:not([type="hidden"]), textarea')] as HTMLInputElement[];
    const typed = fields.filter(isSensitiveField).map((field) => field.value);
    return { isField: isSensitiveField(el), texts: [...new Set([...typed, ...secretTexts(document.documentElement)])].filter(Boolean) };
  };

  // ==================== SHADOW-PIERCING HIT-TEST / OCCLUSION CHECKER ====================

  function deepElementFromPoint(x: number, y: number, topIn = (root: DocumentOrShadowRoot) => root.elementFromPoint(x, y)) {
    let hit = topIn(document);
    let guard = 0;
    while (hit && guard++ < 10) {
      const sr = pageShadowRootOf(hit);
      if (!sr || typeof sr.elementFromPoint !== 'function') break;
      const inner = topIn(sr);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  }

  /** The element of the page at a point, under our own panels. */
  function pageElementAt(x: number, y: number) {
    const hit = deepElementFromPoint(x, y);
    if (!hit || hit !== window.__nsmPanels) return hit;
    return deepElementFromPoint(x, y, (root) => root.elementsFromPoint(x, y).find((el) => el !== hit) ?? null);
  }

  /** The middle of what is drawn of it: that of a link over two lines can lie beside both parts. */
  function middleOf(el: Element, rect = el.getBoundingClientRect()): { x: number; y: number } {
    const middle = ({ left, top, width, height }: DOMRect) => ({ x: left + width / 2, y: top + height / 2 });
    const at = middle(rect);
    const parts = [...el.getClientRects()];
    if (parts.length < 2 || parts.some(({ left, right, top, bottom }) => at.x >= left && at.x <= right && at.y >= top && at.y <= bottom)) return at;
    return middle(parts.reduce((most, part) => (part.width * part.height > most.width * most.height ? part : most)));
  }

  const PRESSED = ['button', 'link', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'switch', 'treeitem'];

  /** A click on `hit` is a click on `target`, and on nothing else that could be pressed by another name. */
  function reaches(target: Element, hit: Element): boolean {
    for (const el of drawnAround(hit)) {
      if (el === target) return true;
      if (PRESSED.includes(getRole(el)) && getLabel(el) !== getLabel(target)) return false;
      if (el.tagName !== 'LABEL') continue;
      if ((el as HTMLLabelElement).control === target || (el.contains(target) && !matches(target, 'a, button, input, select, textarea'))) return true;
    }
    // Bare words between the tags of a component are drawn in a slot of its button.
    const words = pageShadowRootOf(hit)?.querySelector<HTMLSlotElement>('slot:not([name])');
    const hasSlottedText = Boolean(
      words &&
        window.getComputedStyle(target).pointerEvents !== 'none' &&
        words.assignedNodes().some((node) => node.nodeType === Node.TEXT_NODE && Boolean(node.textContent?.trim()))
    );
    return (hasSlottedText && reaches(target, words as HTMLSlotElement)) || isDrawingOf(hit, target);
  }

  function isRelatedInteractiveTarget(target: Element, hit: Element) {
    if (!target || !hit) return false;
    if (target === hit) return true;
    if (target.contains && target.contains(hit)) return true;
    if (hit.contains && hit.contains(target)) {
      const tag = hit.tagName ? hit.tagName.toLowerCase() : '';
      if (['label', 'button', 'a', 'summary'].includes(tag)) return true;
    }
    // Associated <label for="...">
    if (idOf(target) && hit.tagName?.toLowerCase() === 'label' && hit.getAttribute('for') === idOf(target)) {
      return true;
    }
    // Composed Shadow DOM containment check
    let cur: Element | null = hit;
    let depth = 0;
    while (cur && depth++ < 25) {
      if (cur === target) return true;
      const root: Node | null = cur.getRootNode ? cur.getRootNode() : null;
      cur = cur.parentElement || ((root as ShadowRoot | null)?.host ?? null);
    }
    return false;
  }

  /** The element at a point of the visible page, given in the coordinates of a screenshot. */
  window.__nsmElementAt = (x, y) => {
    const seen = visibleArea();
    const hit = deepElementFromPoint(x + seen.x, y + seen.y);
    if (hit && hit === window.__nsmPanels && window.__nsmIsStopPillAt?.(x, y)) {
      return deepElementFromPoint(x + seen.x, y + seen.y, (root) => root.elementsFromPoint(x + seen.x, y + seen.y).find((el) => el !== hit) ?? null);
    }
    return hit;
  };

  window.__nsmCheckHitTest = function (ref, x, y, isStrict = false, expectedName) {
    const weak = ref && window.__nsmElementMap ? window.__nsmElementMap[ref] : null;
    const target = weak ? weak.deref() : null;
    if (!target || !target.isConnected) return isStrict ? null : { occluded: false };

    if (typeof expectedName === 'string') {
      const currentName = itemNameOf(target);
      if (currentName !== expectedName) return { occluded: true, changedTo: currentName };
    }

    // Our own panels take the click as well.
    const hit = window.__nsmElementAt?.(x, y);
    if (!hit || (isStrict ? reaches : isRelatedInteractiveTarget)(target, hit)) {
      return { occluded: false };
    }

    const st = window.getComputedStyle(hit);
    const hitRef = getOrAssignRef(hit);
    return {
      occluded: true,
      point: [x, y],
      occludedBy: {
        ref: hitRef,
        tagName: hit.tagName ? hit.tagName.toLowerCase() : 'unknown',
        id: idOf(hit),
        className: typeof hit.className === 'string' ? hideProtected(hit.className.trim()).slice(0, 100) : '',
        role: getRole(hit),
        text: hit === window.__nsmPanels ? 'a panel of this extension' : getLabel(hit).slice(0, 80),
        position: st.position,
        zIndex: st.zIndex,
      },
    };
  };

  // ==================== ACCESSIBILITY TREE GENERATOR ====================

  window.__generateAccessibilityTree = function (
    filter = 'all',
    maxDepth = 15,
    maxChars = 50000,
    rootRefId = null,
    options = {}
  ) {
    try {
      const findDataMode = Boolean(options && options.findData);
      const snapshotMapMode = Boolean(options && options.snapshotMap);
      const readShadowRoots = options && options.shadowRoots !== false;
      const skipped = { outside: 0, deeper: 0, frames: window.__nsmFrames?.() ?? [] };
      const lines: string[] = [];
      const items: NsmFindItem[] = [];
      const refSignatures: Record<string, string> = {};
      const containerTexts = new Map<Element, AroundText>();
      /** The listed elements around the one that is read. */
      const around: NsmFindItem[] = [];
      let place = '';
      let isShut = false;
      let squeezer: Element | null = null;
      /** The modal dialogs, each with the items it holds. */
      const modals: { el: Element; from: number; to: number }[] = [];
      /** A click at their place gets to them. */
      const hits = new Set<NsmFindItem>();
      /** On the screen, and a click at their place lands on something else. */
      const covered = new Set<NsmFindItem>();
      const transparent = new Set<Element>();
      // Asked once: each of these makes the browser look at the layout again, and reading changes nothing in it.
      const { innerWidth, innerHeight, scrollX, scrollY } = window;
      const page = findDataMode ? pageEdges() : { left: 0, right: 0 };
      let measured: { el: Element; rect: DOMRect } | undefined;
      const rectOf = (el: Element) => (measured?.el === el ? measured : (measured = { el, rect: el.getBoundingClientRect() })).rect;
      let totalChars = 0;
      let truncated = false;
      let visitedNodes = 0;
      let shadowTruncated = false;
      const shadowDeadline = Date.now() + 1500;
      const MAX_TRAVERSE_NODES = 20000;

      function getChildElements(el: Element): ArrayLike<Element> {
        const tag = el.tagName ? el.tagName.toLowerCase() : '';
        if (tag === 'slot' && 'assignedElements' in el) {
          const assigned = (el as HTMLSlotElement).assignedElements();
          if (assigned && assigned.length > 0) return assigned;
        }
        if (readShadowRoots) {
          const sr = pageShadowRootOf(el);
          if (sr && sr.children && sr.children.length > 0) {
            if (visitedNodes > MAX_TRAVERSE_NODES || Date.now() > shadowDeadline) {
              shadowTruncated = true;
              return childrenOf(el);
            }
            // Its own children come through the slots, and those without a slot are not drawn.
            return sr.children;
          }
        }
        return childrenOf(el);
      }

      /** What is drawn, through slots and shadow roots as well. */
      function holdsControl(el: Element): boolean {
        return Array.from(getChildElements(el)).some((child) => matches(child, 'a, button, input, select, textarea, [role], [tabindex]') || holdsControl(child));
      }

      function includeElement(el: Element) {
        const tag = el.tagName ? el.tagName.toLowerCase() : '';
        if (['script', 'style', 'meta', 'link', 'title', 'noscript', 'path'].includes(tag)) {
          return false;
        }
        if (tag === 'svg' && !saysMoreThanItsControl(el)) return false;
        if (el.getAttribute('aria-hidden') === 'true') return false;
        if (!isVisible(el)) {
          if (!findDataMode || !isTransparentControl(el)) return false;
          transparent.add(el);
        }
        if (!isInteractive(el) && (filter === 'interactive' || !isLandmarkOrSemantic(el))) return false;
        if (rootRefId) return true;
        const near = isNear(el);
        if (near || !findDataMode) {
          if (!near) skipped.outside++;
          return near;
        }
        // Scrolling can bring it into view, unlike a skip link parked at -9999px.
        return !isBeforeStart(el);
      }

      function isNear(el: Element) {
        const rect = rectOf(el);
        return rect.bottom >= -200 && rect.top <= innerHeight + 200 && rect.right >= -200 && rect.left <= innerWidth + 200;
      }

      function isBeforeStart(el: Element) {
        const label = visibleLabelOf(el);
        const target = label ?? el;
        const { width, height, right, bottom } = rectOf(target);
        if (label && width === 0 && height === 0) return false;
        return (right + scrollX <= page.left && !scrollsInItself(target, 'X', true)) || (bottom + scrollY <= 0 && !scrollsInItself(target, 'Y', true));
      }

      /** Why nobody can press it as the page stands. Only what is certain: anything else stays a rival of the others. */
      function isOutOfReach(el: Element, isHit: boolean, isOnScreen: boolean): boolean {
        if (isShut || isHit) return isShut;
        const { width, height } = rectOf(el);
        if (squeezer || ((width === 0 || height === 0) && isSqueezed(el))) return true;
        const box = visibleLabelOf(el) ?? el;
        const boxRect = rectOf(box);
        // Over an edge of the page: a menu that is pushed aside until it is opened.
        if (boxRect.width > 0 && (isBeforeStart(el) || (boxRect.left + scrollX >= page.right && !scrollsInItself(box, 'X')))) return true;
        if (el.checkVisibility?.({ opacityProperty: true }) !== false) return false;
        // Faded out, or in a part that is not drawn.
        return isOnScreen || !el.checkVisibility() || (!transparent.has(el) && window.getComputedStyle(el).pointerEvents === 'none');
      }

      const elementOf = ({ ref }: NsmFindItem) => window.__nsmElementMap[ref].deref() as Element;

      function traverse(el: Element, depth: number) {
        if (depth > maxDepth || (truncated && !snapshotMapMode)) return;
        if (!el || !el.tagName) return;

        const outer = around.length;
        const [outerPlace, wasShut, outerSqueezer] = [place, isShut, squeezer];
        if (findDataMode) {
          // An open dialog that says nothing itself was left in a hidden part by mistake.
          isShut = matches(el, SHUT) || (isShut && !(isModal(el) && !el.closest('[inert]')));
          if (squeezer && floatsOutOf(squeezer, el)) squeezer = null;
        }
        const shouldInclude = includeElement(el) || (depth === 0 && rootRefId !== null);
        if (shouldInclude) {
          const role = getRole(el);
          const label = getLabel(el);
          const ref = getOrAssignRef(el);
          const sensitive = isSensitiveField(el);
          // The name of a text field is not its value, unless the page repeats the value there.
          const isNamed = !sensitive || ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && !(el.value && label.includes(el.value)));

          let line = `${'  '.repeat(depth)}${role}`;
          if (label) {
            const cleanLabel = isNamed ? label.replace(/\s+/g, ' ').slice(0, 120).replace(/"/g, '\\"') : REDACTED;
            line += ` "${cleanLabel}"`;
          }
          line += ` [${ref}]`;
          let box = '';
          if (options && options.boxes) {
            const rect = el.getBoundingClientRect();
            const { x, y } = visibleArea();
            box = ` @(${Math.round(rect.left - x)},${Math.round(rect.top - y)},${Math.round(rect.width)},${Math.round(rect.height)})`;
          }
          const head = line.length;

          const href = el.getAttribute('href');
          if (href && el.tagName.toLowerCase() === 'a') {
            line += ` href="${hideProtected(href).slice(0, 120)}"`;
          }
          const typeAttr = el.getAttribute('type');
          if (typeAttr) line += ` type="${typeAttr}"`;

          let itemValue = '';
          if (
            (el instanceof HTMLInputElement ||
              el instanceof HTMLTextAreaElement ||
              el instanceof HTMLSelectElement) &&
            el.value
          ) {
            if (sensitive) {
              line += ` value="[REDACTED]"`;
              itemValue = '[REDACTED]';
            } else {
              const shown = hideProtected(
                el instanceof HTMLSelectElement
                  ? [...el.selectedOptions].map((option) => (option.textContent || '').replace(/\s+/g, ' ').trim()).join(', ')
                  : String(el.value)
              );
              line += ` value="${shown.slice(0, 80).replace(/"/g, '\\"')}"`;
              itemValue = shown.slice(0, 100);
            }
          }
          for (const state of statesOf(el)) line += ` ${state}`;

          // The next diff compares whole lists: neither boxes nor a shorter output are a change of the page.
          if (snapshotMapMode) refSignatures[ref] = line.trim();
          line = line.slice(0, head) + box + line.slice(head);
          if (!truncated) lines.push(line);
          if (findDataMode) {
            const name = !isNamed ? '' : label.replace(/\s+/g, ' ').slice(0, 100);
            const within = around.filter((item) => name && item.name === name).map((item) => item.ref);
            const rect = rectOf(el);
            const isInWindow = rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 && rect.left < innerWidth && rect.top < innerHeight;
            const { x, y } = isInWindow ? middleOf(el, rect) : { x: -1, y: -1 };
            const isOnScreen = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
            const hit = isOnScreen && pageElementAt(x, y);
            const isHit = Boolean(hit && reaches(el, hit));
            const item: NsmFindItem = {
              ref,
              role,
              name,
              value: itemValue,
              ...(isNear(el) ? {} : { offscreen: true }),
              ...(within.length ? { within } : {}),
              ...(isClickableAttr(el) ? { clickable: true } : {}),
              ...(isOutOfReach(el, isHit, isOnScreen) ? { outOfReach: true } : {}),
              ...(place ? { place } : {}),
              ...extractFindMetadata(el, containerTexts),
            };
            items.push(item);
            around.push(item);
            if (isHit) hits.add(item);
            else if (hit) covered.add(item);
          }

          totalChars += line.length + 1;
          if (totalChars > maxChars) {
            truncated = true;
            if (!snapshotMapMode) return;
          }
        }

        const firstInside = items.length;
        const part = findDataMode && placeOf(el);
        if (part && !place.endsWith(part)) place += `${place && ' > '}${part}`;

        visitedNodes++;
        if (depth === maxDepth && holdsControl(el)) skipped.deeper++;
        const childEls = depth < maxDepth ? getChildElements(el) : [];
        if (childEls && childEls.length > 0 && depth < maxDepth) {
          if (findDataMode && !squeezer && isSqueezed(el)) squeezer = el;
          for (let i = 0; i < childEls.length; i++) {
            if (truncated && !snapshotMapMode) break;
            traverse(childEls[i], shouldInclude ? depth + 1 : depth);
          }
        }
        around.length = outer;
        if (findDataMode && isModal(el) && !isShut && boxOf(el)) modals.push({ el, from: firstInside - Number(shouldInclude), to: items.length });
        [place, isShut, squeezer] = [outerPlace, wasShut, outerSqueezer];
      }

      // Clean dead WeakRefs
      for (const [k, weak] of Object.entries(window.__nsmElementMap)) {
        if (!weak.deref()) delete window.__nsmElementMap[k];
      }

      let rootEl: Element = document.body || document.documentElement;
      if (rootRefId) {
        const weak = window.__nsmElementMap[rootRefId];
        if (!weak) {
          return {
            error: notHere(rootRefId),
            pageContent: '',
            viewport: { width: window.innerWidth, height: window.innerHeight },
          };
        }
        const deref = weak.deref();
        if (!deref) {
          return {
            error: `Element '${rootRefId}' is no longer attached to DOM.`,
            pageContent: '',
            viewport: { width: window.innerWidth, height: window.innerHeight },
          };
        }
        rootEl = deref;
      }

      if (rootEl) traverse(rootEl, 0);
      const native = modals.filter(({ el }) => el.tagName === 'DIALOG' && matches(el, ':modal'));
      for (const modal of modals) {
        const outside = [...items.slice(0, modal.from), ...items.slice(modal.to)];
        // The browser shuts the page behind the one it has opened. For others only what is covered on screen is out of reach.
        const isNative = native.length === 1 && native[0] === modal;
        for (const item of outside) if (!hits.has(item) && (isNative || covered.has(item))) item.outOfReach = true;
      }

      let pageContent = lines.join('\n');
      if (truncated) {
        pageContent +=
          '\n\n[Output truncated due to max_chars limit. Use filter="interactive", smaller depth, or ref_id to inspect a specific subtree.]';
      }
      if (shadowTruncated) {
        pageContent +=
          '\n\n[Some large Shadow DOM web components exceeded the traversal budget. Pass ref_id of a parent component to inspect inside it.]';
      }

      const result: NsmTreeResult = {
        pageContent: findDataMode ? '' : pageContent,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        url: location.href,
        title: document.title,
        skipped,
        ...(truncated ? { truncated } : {}),
        scroll: [Math.round(window.scrollX), Math.round(window.scrollY)],
      };
      if (findDataMode) {
        if (transparent.size) {
          for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const field = elementOf(item);
            if (!item.name || !transparent.has(field)) continue;
            // shortcut: a drawing is one of the four before or after its field, look further when a page has it elsewhere
            const near = items.slice(Math.max(0, i - 4), i + 5);
            const drawn = near.find(
              (other) => other !== item && other.name === item.name && !transparent.has(elementOf(other)) && isInteractive(elementOf(other)) && isDrawingOf(field, elementOf(other))
            );
            if (drawn) item.drawnBy = drawn.ref;
          }
        }
        result.items = items;
      }
      if (snapshotMapMode) result.refSignatures = refSignatures;
      return result;
    } catch (err) {
      return {
        error: err instanceof Error && err.message ? err.message : String(err),
        pageContent: '',
        viewport: { width: window.innerWidth, height: window.innerHeight },
      };
    }
  };

  // Helper to resolve a ref_N element, scroll it into view, and return center coordinates
  window.__nsmResolveRef = function (ref, scrollIntoViewIfNeeded = true) {
    const weak = window.__nsmElementMap && window.__nsmElementMap[ref];
    if (!weak) {
      return { error: notHere(ref) };
    }
    const el = weak.deref();
    if (!el || !el.isConnected) {
      return { error: `Element ${ref} was removed from DOM. Call read_page again.` };
    }
    if (scrollIntoViewIfNeeded) {
      const r0 = el.getBoundingClientRect();
      const { x, y, width, height } = visibleArea();
      if (r0.top < y || r0.bottom > y + height || r0.left < x || r0.right > x + width) {
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      }
    }
    const rect = el.getBoundingClientRect();
    const seen = visibleArea();
    const middle = middleOf(el, rect);
    return {
      x: Math.round(middle.x - seen.x),
      y: Math.round(middle.y - seen.y),
      rect: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      tagName: el.tagName.toLowerCase(),
      role: getRole(el),
      label: getLabel(el),
    };
  };
})();
