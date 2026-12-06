// The gallery's states for /library's folders (fixtures.js registers them with its own builders). Each is reached the way a
// person reaches it: the page opened in a folder (`f=`), or a tap, against stubbed list and folder routes.
import { ok } from "./stubs.js";

const MB = 1024 * 1024;
const TREE = [
  { id: "fa", parentId: null, name: "Board Meetings" },
  { id: "fb", parentId: null, name: "Site Visits" },
  { id: "fc", parentId: "fa", name: "2026" },
];
const FOLDERS = [
  { id: "fa", name: "Board Meetings", items: 3 },
  { id: "fb", name: "Site Visits", items: 1 },
];

const WRITE =
  /^(POST \/api\/library\/(trash|restore|move)|POST \/api\/library\/[^/]+\/(trash|restore)|PATCH \/api\/library\/(folders\/)?[^/]+)$/;

/**
 * The list route answering as the page's writes left things: trashed or moved rows are gone, a restore brings them back, a
 * rename shows. Every write route answers success, so a trash, move or rename shows its Undo toast.
 * @param {Record<string, (body: any, query: URLSearchParams) => any>} api
 */
function withWrites(api) {
  const list = api["GET /api/library"];
  /** @type {Set<string>} */
  const gone = new Set();
  /** @type {Map<string, string>} */
  const names = new Map();
  /** @param {string} key */
  const write = (key) => (/** @type {any} */ body) => {
    const [method, path] = key.split(" ");
    const ids = [...(body.files ?? []), ...(body.folders ?? []), path?.split("/")[3] ?? ""];
    if (path?.endsWith("/restore")) for (const id of ids) gone.delete(id);
    else if (method === "PATCH") {
      if (body.name) names.set(path?.split("/").at(-1) ?? "", body.name);
    } else for (const id of ids) gone.add(id);
    return ok({});
  };
  return new Proxy(api, {
    get(target, key) {
      if (typeof key === "string" && WRITE.test(key)) return write(key);
      if (key !== "GET /api/library" || !list) return Reflect.get(target, key);
      return (/** @type {any} */ body, /** @type {any} */ query) => {
        const at = list(body, query);
        const shown = (/** @type {{id: string, name: string, ext?: string}[]} */ rows) =>
          rows
            .filter((r) => !gone.has(r.id))
            .map((r) => (names.has(r.id) ? { ...r, name: names.get(r.id) + (r.ext ? `.${r.ext}` : "") } : r));
        return ok({ ...at.body, files: shown(at.body.files), folders: shown(at.body.folders ?? []) });
      };
    },
  });
}

/** @param {{library: (id: string, title: string, reply: any, steps?: object[]) => any, listed: (o: object) => any, row: (...a: any[]) => any}} b */
export function folderStates({ library, listed, row }) {
  /** @param {string} id @param {string} title @param {object} o @param {object[]} [steps] @param {string} [search] */
  const state = (id, title, o, steps = [], search = "") => {
    const made = library(id, title, listed(o), steps);
    made.search = search;
    // A folder made here (the move picker's New Folder) joins this state's tree.
    const tree = [...TREE];
    made.api["GET /api/library/folders"] = () => ok({ folders: tree });
    made.api["POST /api/library/folders"] = (/** @type {any} */ body) => {
      const id = `fn${tree.length}`;
      tree.push({ id, parentId: body.parentId ?? null, name: body.name });
      return ok({ id });
    };
    made.api = withWrites(made.api);
    return made;
  };
  const deck = row("d1", "Q3 Board Pack.pptx", "pptx", 12 * MB, {
    kind: "deck",
    derived: { state: "ready", pages: 18 },
  });
  const minutes = row("d2", "Minutes.pdf", "pdf", 1 * MB, { kind: "document" });
  const inside = {
    folder: { id: "fa", name: "Board Meetings" },
    path: [{ id: "fa", name: "Board Meetings" }],
    folders: [{ id: "fc", name: "2026", items: 4 }],
    files: [deck, minutes],
    others: [],
    upNext: [],
  };
  return [
    state("l-folders-root", "Folders: the root, folders first", { folders: FOLDERS, path: [] }),
    state("l-folders-inside", "Folders: inside one, with its title and Back", inside, [], "f=fa"),
    state(
      "l-folders-upnext",
      "Folders: Up Next names each file's folder, so two Q3 Board Packs differ",
      {
        ...inside,
        files: [{ ...deck, selected: true }, minutes],
        others: [
          row("o1", "Q3 Board Pack.pptx", "pptx", 18 * MB, { kind: "deck", selected: true, folder: "Teaching" }),
          row("o2", "Notes.pdf", "pdf", 1 * MB, { kind: "document", selected: true }),
        ],
        upNext: ["d1", "o1", "o2"],
      },
      [],
      "f=fa",
    ),
    state("l-folders-empty", "Folders: an empty folder", { ...inside, folders: [], files: [] }, [], "f=fa"),
    state(
      "l-folders-new-rename",
      "Folders: a new folder, its name field open",
      {
        folders: [{ id: "fnew", name: "Untitled folder", items: 0 }, ...FOLDERS],
        path: [],
      },
      [{ click: "[data-key='folder:fnew:more']" }, { click: ".menu-item" }],
    ),
    state("l-folders-move-sheet", "Folders: the move picker", { folders: FOLDERS, path: [] }, [
      { click: "[data-key='all:f3:more']" },
      { click: ".menu-item:nth-child(3)" },
    ]),
    state("l-folders-select", "Folders: Select mode, two chosen", { folders: FOLDERS, path: [] }, [
      { click: "#select" },
      { click: "#file-list > li:nth-child(1) .lib-open" },
      { click: "#file-list > li:nth-child(4) .lib-open" },
    ]),
    state("l-folders-trash-undo", "Folders: a folder trashed, with Undo", { folders: FOLDERS, path: [] }, [
      { click: "#file-list > li:nth-child(1) .lib-open" },
      { click: "[data-feature='select-trash']" },
    ]),
    state("l-folders-moved", "Folders: a folder moved into another, with Undo", { folders: FOLDERS, path: [] }, [
      { click: "#file-list > li:nth-child(2) .lib-open" },
      { click: "[data-feature='select-move']" },
      { click: ".sheet-bubble .lib-menu > button:not([disabled])" },
      { click: ".sheet-bubble .btn.primary" },
    ]),
    state("l-folders-renamed", "Folders: a folder renamed, with Undo", { folders: FOLDERS, path: [] }, [
      { click: "[data-key='folder:fb:more']" },
      { click: ".menu-item" },
      { type: [".leave .field", "Reports"] },
      { click: "[data-feature='ask-go']" },
    ]),
    state("l-folders-filter", "Folders: the name filter", { folders: FOLDERS, path: [] }, [
      { click: "#filter-open" },
      { type: [".lib-filter input", "board"] },
    ]),
  ];
}
