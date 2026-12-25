// Not Simple MCP: while a picture is taken for an agent, the sensitive fields of this frame that show their text show dots.
// cdp/take-picture.ts puts it into every frame before the first picture of a page.
import { isSensitiveField } from '../shared/sensitive.ts';
import { shadowRootOf } from '../shared/shadow-root.ts';

(function () {
  if (window.__nsmCoverSecrets) return;

  type TextField = HTMLInputElement | HTMLTextAreaElement;
  const WITHOUT_TEXT = ['password', 'hidden', 'checkbox', 'radio', 'range', 'color', 'file', 'submit', 'button', 'reset', 'image'];
  let restore: (() => () => void)[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Fields the page has opened since the cover, also when it has hidden them again or put them out: some pages put another field in the place of a password. */
  let shown = 0;
  const watcher = new MutationObserver((changes) => {
    shown += changes.filter(({ oldValue }) => oldValue?.toLowerCase() === 'password').length;
    for (const node of changes.flatMap(({ addedNodes }) => [...addedNodes])) if (node instanceof Element) shown += inSight(openFields(node));
  });

  /** A half-typed number or date has no value, and the person sees it all the same. */
  const showsText = (el: Element): el is TextField =>
    (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !WITHOUT_TEXT.includes(el.type))) &&
    (el.value !== '' || el.validity.badInput);

  /** A folded field has dots too, because the print style of the page may unfold it in a PDF. Nobody sees it now, so it is not counted. */
  const inSight = (fields: TextField[]) => fields.filter((el) => el.offsetWidth > 0).length;

  /** A font of dots is not enough: when its file has not come, Chrome draws the letters. */
  const hasDots = (el: Element) => (getComputedStyle(el) as CSSStyleDeclaration & { webkitTextSecurity?: string }).webkitTextSecurity !== 'none';

  function openFields(root: Document | ShadowRoot | Element = document): TextField[] {
    watcher.observe(root, { subtree: true, childList: true, attributeFilter: ['type'], attributeOldValue: true });
    return [...(root instanceof Element ? [root] : []), ...root.querySelectorAll('*')].flatMap((el) => {
      const inner = shadowRootOf(el);
      // The rule remembers it, also an empty one, for the time after its "show" button.
      if (el instanceof HTMLInputElement && el.type === 'password') isSensitiveField(el);
      return [...(showsText(el) && isSensitiveField(el) && !hasDots(el) ? [el] : []), ...(inner ? openFields(inner) : [])];
    });
  }

  /** Reads, and returns what writes: a read after a write makes Chrome lay out the whole page again, for every field. */
  function drawDots(el: TextField) {
    const { style, scrollLeft: left, scrollTop: top, offsetWidth } = el;
    // A folded field has no size on screen, so leave its width and height untouched.
    const fixed = offsetWidth > 0 ? (getComputedStyle(el) as CSSStyleDeclaration & { fieldSizing?: string }) : null;
    const before = el.getAttribute('style');
    // A field as wide as its text would get another size.
    const dots = Object.entries({
      '-webkit-text-security': 'disc',
      ...(fixed?.fieldSizing === 'content' ? { width: fixed.width, height: fixed.height } : {}),
    });
    const old = dots.map(([name]) => [name, style.getPropertyValue(name), style.getPropertyPriority(name)]);
    return () => {
      for (const [name, value] of dots) style.setProperty(name, value, 'important');
      const covered = el.getAttribute('style');
      restore.push(() => {
        const untouched = el.getAttribute('style') === covered;
        for (const [name, value, priority] of old) {
          if (value) style.setProperty(name, value, priority);
          else style.removeProperty(name);
        }
        if (untouched && before === null) el.removeAttribute('style');
        else if (untouched && before !== el.getAttribute('style')) el.setAttribute('style', before!);
        // Dots are narrower than letters, so the text may have moved.
        return () => {
          if (el.scrollLeft !== left || el.scrollTop !== top) el.scrollTo({ left, top, behavior: 'instant' });
        };
      });
    };
  }

  function putBack() {
    clearTimeout(timer);
    watcher.disconnect();
    restore.map((undo) => undo()).forEach((scrollBack) => scrollBack());
    restore = [];
  }

  /** A picture may show what the frame has painted last. A frame out of sight paints nothing. */
  const painted = () =>
    new Promise<void>((done) => {
      requestAnimationFrame(() => requestAnimationFrame(() => done()));
      setTimeout(done, 200);
    });

  window.__nsmCoverSecrets = async (ms) => {
    putBack();
    shown = 0;
    const open = openFields();
    timer = setTimeout(putBack, ms);
    const seen = inSight(open);
    open.map(drawDots).forEach((draw) => draw());
    if (seen) await painted();
    return seen;
  };

  window.__nsmUncoverSecrets = () => {
    const open = inSight(openFields()) + shown;
    putBack();
    return open;
  };
})();
