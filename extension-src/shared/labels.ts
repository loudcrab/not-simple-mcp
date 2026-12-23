/** The labels of a tree: by the control each of them names, and by its `for`. */
type Labels = Map<Element | string, Element[]>;

let known: { byRoot: Map<Node, Labels>; changes: MutationObserver } | undefined;

/**
 * Chrome walks the whole tree for every element that is asked for its labels, so the tree is asked for all of them at once,
 * and again as soon as something has changed. Nothing is kept or watched after the running script has ended.
 */
export function labelsIn(root: Node): Labels {
  if (!known) {
    const byRoot = new Map<Node, Labels>();
    const changes = new MutationObserver(() => byRoot.clear());
    known = { byRoot, changes };
    queueMicrotask(() => {
      changes.disconnect();
      known = undefined;
    });
  }
  const { byRoot, changes } = known;
  if (changes.takeRecords().length) byRoot.clear();
  const kept = byRoot.get(root);
  if (kept) return kept;
  const labels: Labels = new Map();
  for (const label of (root as ParentNode).querySelectorAll?.('label') ?? []) {
    const { control, htmlFor } = label;
    // The same as `control.labels`, which a custom element does not have.
    for (const key of [control && 'labels' in control && control, htmlFor]) if (key) labels.get(key)?.push(label) ?? labels.set(key, [label]);
  }
  changes.observe(root, { subtree: true, childList: true, attributeFilter: ['for', 'id', 'type'] });
  byRoot.set(root, labels);
  return labels;
}

/** The text of an element without the parts that `selector` names. Not from a clone: with every node taken out of it Chrome looks up all labels again. */
export function textWithout(el: Element, selector: string): string {
  let text = '';
  for (const node of el.childNodes) {
    if (node.nodeType === 3) text += node.textContent;
    else if (node.nodeType === 1 && !(node as Element).matches(selector)) text += textWithout(node as Element, selector);
  }
  return text;
}
