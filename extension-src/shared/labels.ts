/** The labels of a tree: by the control each of them names, and by its `for`. */
type Labels = Map<Element | string, Element[]>;

let known: Map<Node, Labels> | null = null;

/** Chrome walks the whole tree for every element that is asked for its labels, so the tree is asked for all of them at once. */
export function labelsIn(root: Node): Labels {
  const kept = known?.get(root);
  if (kept) return kept;
  const labels: Labels = new Map();
  for (const label of (root as ParentNode).querySelectorAll?.('label') ?? []) {
    const { control, htmlFor } = label;
    // The same as `control.labels`, which a custom element does not have.
    for (const key of [control && 'labels' in control && control, htmlFor]) if (key) labels.get(key)?.push(label) ?? labels.set(key, [label]);
  }
  known?.set(root, labels);
  return labels;
}

/** The text of an element without the parts that `selector` names. A copy of the element costs more: it has new controls in it. */
export function textWithout(el: Element, selector: string): string {
  let text = '';
  for (const node of el.childNodes) {
    if (node.nodeType === 3) text += node.textContent;
    else if (node.nodeType === 1 && !(node as Element).matches(selector)) text += textWithout(node as Element, selector);
  }
  return text;
}

/** Collects the labels of a tree once for all of `read`, which must not change the page. */
export function withLabels<T>(read: () => T): T {
  if (known) return read();
  known = new Map();
  try {
    return read();
  } finally {
    known = null;
  }
}
