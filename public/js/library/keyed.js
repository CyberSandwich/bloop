// Keyed updates for a region that repaints often: a node is made again only when what it was made from changes, and
// the parent's children are moved only where they are out of place, so a focused button is never taken out and put back.

/** One pass of a region's paint: ask `get` for each node, `apply` them to their parents, then call `done`. */
export function createKeyed() {
  /** @type {Map<string, {sig: string, node: Element}>} */
  const held = new Map();
  /** @type {Set<string>} */
  let used = new Set();
  /** The node that replaced the one holding focus. @type {Element | null} */
  let refocus = null;

  return {
    /**
     * The node for `key`: the one held while `sig` (what it is made from) is the same, else `build()`'s.
     * @param {string} key @param {unknown} sig @param {() => Element} build
     */
    get(key, sig, build) {
      used.add(key);
      const [was, now] = [held.get(key), JSON.stringify(sig)];
      if (was?.sig === now) return was.node;
      const node = build();
      if (was?.node.contains(document.activeElement)) refocus = node;
      held.set(key, { sig: now, node });
      return node;
    },
    /** Puts `nodes` in `parent`, in order, moving only those out of place. @param {Element} parent @param {Element[]} nodes */
    apply(parent, nodes) {
      nodes.forEach((node, i) => {
        const at = parent.children[i];
        if (at !== node) parent.insertBefore(node, at ?? null);
      });
      while (parent.children.length > nodes.length) parent.lastElementChild?.remove();
    },
    /** Ends the pass: lets go of every node it did not ask for and gives focus back to the one that replaced its holder. */
    done() {
      for (const key of held.keys()) if (!used.has(key)) held.delete(key);
      used = new Set();
      if (refocus instanceof HTMLElement) refocus.focus();
      refocus = null;
    },
  };
}
