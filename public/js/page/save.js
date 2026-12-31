// Save to Library on a public page, for who is logged in: a link into their own Library, which asks once and makes the
// copy, so a visitor's script needs no way into the app. Only that page loads it.
import { M } from "../core/copy-library-menus.js";
import { register } from "../library/commands.js";
import { downloadable } from "../library/source.js";
import { store } from "../library/state.js";
import { isLink } from "../library/tree.js";

/**
 * Where the Library takes what was picked from: files and links by their address, folders by the page's own ids.
 * @param {string} page its name @param {string[]} picked ids @param {ReadonlyMap<string, {isFolder: boolean}>} byId
 */
export function saveAddress(page, picked, byId) {
  const of = (/** @type {boolean} */ folders) => picked.filter((id) => byId.get(id)?.isFolder === folders).join(",");
  const query = new URLSearchParams({ page });
  for (const [key, ids] of [
    ["save", of(false)],
    ["folders", of(true)],
  ])
    if (ids) query.set(/** @type {string} */ (key), /** @type {string} */ (ids));
  return `/library?${query}`;
}

/** A link, a file its owner lets visitors download, or a folder that holds one of them. @param {string} id @returns {boolean} */
const savable = (id) => {
  const { tree } = store.get();
  const it = tree?.byId.get(id);
  if (!it) return false;
  return it.isFolder ? (tree?.kids.get(id) ?? []).some((kid) => savable(kid.id)) : isLink(it) || downloadable(it);
};

/** @param {string} page the page's name */
export function mountSave(page) {
  register([
    {
      id: "save",
      label: M.cmd.save,
      keys: [],
      when: (s, arg) => s.guest && s.signedIn && (arg ? [arg] : [...s.sel]).some(savable),
      run(arg) {
        const { tree, sel } = store.get();
        location.assign(saveAddress(page, arg ? [arg] : [...sel], tree?.byId ?? new Map()));
      },
    },
  ]);
}
