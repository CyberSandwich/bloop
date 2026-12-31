// Your Page's card in Settings: its link, whether search engines may list it, whether a deck or a document can be
// downloaded, and how often it was opened. Its picture, words and files are changed in the Library (library/your-page.js).
/** @import {PageView} from "./parts.js" */
import { action, card, redraw, row } from "../auth/cards.js";
import { SET } from "../auth/setting-icons.js";
import { sidesOf } from "../auth/sides.js";
import { ACCOUNT } from "../core/copy-account.js";
import { PAGE as T } from "../core/copy-page.js";
import { icon } from "../core/svg.js";
import { toast } from "../core/toast.js";
import { CHROME_ICONS } from "../library/chrome-icons.js";
import { MENU_ICONS } from "../library/menu-icons.js";
import { claimName } from "./name.js";
import { opensPart } from "./opens.js";
import { call, change, copy } from "./parts.js";

/** @type {[string, string][]} */
const SIDES = [
  ["off", ACCOUNT.off],
  ["on", ACCOUNT.on],
];

/**
 * Draws the card into `host`, and again after every change; nothing where public pages are off (the server then knows no
 * page). The page is read again when the tab is shown again.
 * @param {HTMLElement} host
 */
export async function mountSettings(host) {
  const [read, counted] = await Promise.all([call("GET", "/api/page"), call("GET", "/api/page/opens")]);
  if (!read.ok) return;
  /** @type {PageView} */
  let page = read.value;
  const opens = counted.ok ? counted.value : null;

  const draw = () => {
    host.hidden = false;
    redraw(host, [card("c-page", "", page.name === null ? [claimRow()] : rows())]);
  };
  /** @param {PageView} now */
  const take = (now) => {
    page = now;
    draw();
  };

  const claimRow = () =>
    row({
      mark: CHROME_ICONS.globe,
      name: T.claimTitle,
      line: T.claimLine,
      end: [
        action(
          T.claim,
          "page-claim",
          async () => {
            const now = await claimName(page);
            if (now) take(now);
          },
          "slim primary",
        ),
      ],
    });

  /**
   * A setting that is on or off, by the switch in its row.
   * @param {"searchable" | "downloads"} key @param {import("../types.js").IconPart[]} mark @param {string} name @param {string} feature
   */
  const setting = (key, mark, name, feature) => {
    /** What was said last, which the next word replaces. @type {import("../core/toast.js").Toast | undefined} */
    let said;
    return row({
      mark,
      name,
      end: [
        sidesOf(name, feature, SIDES, page[key] ? "on" : "off", async (to) => {
          const now = await change("PATCH", "/api/page", { [key]: to === "on" });
          if (!now) return false;
          // The switch shows it already; drawn again, it would lose its motion and a press on the way.
          if (now.publishing === page.publishing) page = now;
          else take(now);
          const last = said;
          said = { title: `${name} ${now[key] ? ACCOUNT.on : ACCOUNT.off}`, body: "", tone: "success", replaces: last };
          toast(said);
          return true;
        }),
      ],
    });
  };

  const copyAct = () => {
    const button = action(T.copy, "page-copy", async () => copy(`https://bloop.here/${page.name}`));
    button.prepend(icon(MENU_ICONS.copy ?? []));
    return button;
  };

  const rows = () => [
    row({ mark: CHROME_ICONS.globe, name: `bloop.here/${page.name}`, key: "name", end: [copyAct()] }),
    ...(page.publishing === "on"
      ? []
      : [row({ name: page.publishing === "paused" ? T.paused : T.stopped, line: T.adminLine, key: "publishing" })]),
    setting("searchable", CHROME_ICONS.search, T.search, "page-search"),
    setting("downloads", SET.download, T.downloads, "page-downloads"),
    ...(opens ? opensPart(opens.page) : []),
  ];

  draw();
  document.addEventListener("visibilitychange", async () => {
    if (document.hidden) return;
    const was = page;
    const again = await call("GET", "/api/page");
    // Not over a change that was made meanwhile.
    if (again.ok && page === was && JSON.stringify(again.value) !== JSON.stringify(page)) take(again.value);
  });
}
