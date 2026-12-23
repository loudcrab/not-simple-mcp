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
  const trees = [...held].map(([root, heldByScripts]) => {
    const el = root as Element;
    const classes = [...(el.classList || [])].map((name) => `.${name}`).join('');
    const walker = document.createTreeWalker(root);
    let count = 1;
    while (walker.nextNode()) count++;
    return { element: `${root.nodeName.toLowerCase()}${el.id ? `#${el.id}` : ''}${classes}`, nodes: count, heldByScripts };
  });
  const wanted = trees.filter((tree) => tree.element.toLowerCase().includes(filter.toLowerCase())).sort((a, b) => b.nodes - a.nodes);
  return {
    detachedDomCount: wanted.reduce((sum, tree) => sum + tree.nodes, 0),
    treeCount: wanted.length,
    trees: wanted.slice(0, max),
  };
}
