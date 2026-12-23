/** Trees of elements that are not on the page any more but that its scripts still hold. `nodes` are all live nodes. */
export function detachedTrees(nodes: Node[], filter: string, max: number) {
  const held = new Map<Node, number>();
  for (const node of nodes) {
    try {
      // A template and a parsed document are never shown: they did not leave the page.
      if (node.isConnected || node.ownerDocument !== document) continue;
      const root = node.getRootNode();
      held.set(root, (held.get(root) || 0) + 1);
    } catch {
      // The list also has the prototypes, which are not nodes themselves.
    }
  }
  function describe(root: Node, heldByScripts: number) {
    const el = root as Element;
    // Not el.id and el.classList: in a form these may be fields with such names.
    const attr = (name: string) => el.getAttribute?.(name)?.trim() || '';
    const classes = attr('class').replace(/^|\s+/g, '.').replace(/^\.$/, '');
    const walker = document.createTreeWalker(root);
    let count = 1;
    while (walker.nextNode()) count++;
    return { element: `${root.nodeName.toLowerCase()}${attr('id') ? `#${attr('id')}` : ''}${classes}`, nodes: count, heldByScripts };
  }
  const trees = [...held].flatMap(([root, heldByScripts]) => {
    try {
      return [describe(root, heldByScripts)];
    } catch {
      return []; // Only looks like a node.
    }
  });
  const wanted = trees.filter((tree) => tree.element.toLowerCase().includes(filter.toLowerCase())).sort((a, b) => b.nodes - a.nodes);
  return {
    detachedDomCount: wanted.reduce((sum, tree) => sum + tree.nodes, 0),
    treeCount: wanted.length,
    trees: wanted.slice(0, max),
  };
}
