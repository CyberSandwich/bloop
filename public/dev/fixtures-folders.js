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

/** @param {{library: (id: string, title: string, reply: any, steps?: object[]) => any, listed: (o: object) => any, row: (...a: any[]) => any}} b */
export function folderStates({ library, listed, row }) {
  /** @param {string} id @param {string} title @param {object} o @param {object[]} [steps] @param {string} [search] */
  const state = (id, title, o, steps = [], search = "") => {
    const made = library(id, title, listed(o), steps);
    made.search = search;
    made.api["GET /api/library/folders"] = () => ok({ folders: TREE });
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
    state("l-folders-empty", "Folders: an empty folder", { ...inside, folders: [], files: [] }, [], "f=fa"),
    state(
      "l-folders-new-rename",
      "Folders: a new folder, its name field open",
      {
        folders: [{ id: "fnew", name: "Untitled folder", items: 0 }, ...FOLDERS],
        path: [],
      },
      [{ click: "[data-key='folder:fnew:more']" }, { click: ".lib-menu > button" }],
    ),
    state("l-folders-move-sheet", "Folders: the move picker", { folders: FOLDERS, path: [] }, [
      { click: "[data-key='all:f3:more']" },
      { click: ".lib-menu > button:nth-child(3)" },
    ]),
    state("l-folders-select", "Folders: Select mode, two chosen", { folders: FOLDERS, path: [] }, [
      { click: "#select" },
      { click: "#file-list > li:nth-child(1) .lib-open" },
      { click: "#file-list > li:nth-child(4) .lib-open" },
    ]),
    state("l-folders-filter", "Folders: the name filter", { folders: FOLDERS, path: [] }, [
      { click: "#filter-open" },
      { type: [".lib-filter input", "board"] },
    ]),
  ];
}
