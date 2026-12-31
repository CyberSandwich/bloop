// Save to Library, the Library's side (lazy region "fromPage"): what a public page's link (page/save.js) put in the
// address is asked about once, copied, and shown as copies are.
/** @import {Host} from "./commands.js" */
import { ask } from "../core/ask.js";
import { W } from "../core/copy-library-writes.js";
import { didntLoad } from "../core/did-not-load.js";
import { toast } from "../core/toast.js";
import { CHROME_ICONS } from "./chrome-icons.js";
import { go } from "./commands.js";
import { select } from "./picks.js";
import { need } from "./regions.js";
import { placeOf } from "./tree.js";

/** The page's window; this file is type-checked without the DOM library, as the tests import it. @type {any} */
const g = globalThis;

/** @param {ReturnType<typeof import("./state.js").createStore>} state @param {Host} host */
export async function save(state, host) {
  const query = new URLSearchParams(g.location.search);
  // What is here before it, to tell the copies by. Until it is read the address stays: who has to log in first comes back
  // to it (read.js).
  const seen = state.get().tree ?? (await new Promise((done) => state.on(["tree"], (s) => s.tree && done(s.tree))));
  const before = /** @type {import("./tree.js").Tree} */ (seen);
  // Gone before anything is asked or sent, so a reload never saves twice.
  g.history.replaceState(g.history.state, "", g.location.pathname);
  const list = (/** @type {string} */ key) => query.get(key)?.split(",").filter(Boolean) ?? [];
  const [page, items, folders] = [query.get("page"), list("save"), list("folders")];
  const n = items.length + folders.length;
  if (!page || !n) return;
  const mark = CHROME_ICONS["folder-input"];
  if (!(await ask({ title: W.saveAsk(n), line: W.saveFrom(page), action: W.save, mark }))) return;
  const writes = await need("writes");
  if (!writes) return toast(didntLoad(W.save));
  const reply = await writes.post("/api/library/save", { page, items, folders });
  const refused = /** @type {{code: string}[]} */ ((reply.ok ? reply.value : reply.body)?.refused ?? []);
  if (!reply.ok && !refused.length) {
    const why = W.saveRefused[/** @type {keyof typeof W.saveRefused} */ (reply.code)];
    return why ? toast({ ...why, tone: "warning" }) : writes.refuse(reply, host);
  }
  await host.load();
  const made = (state.get().tree?.kids.get(null) ?? []).map((it) => it.id).filter((id) => !before.byId.has(id));
  if (made.length) {
    const s = state.get();
    if (s.view !== "files" || placeOf(s) !== null) go("files", null);
    select(made);
  }
  if (refused.length)
    toast({ title: W.unsaved(refused.length), body: W.unsavedWhy(refused.map((r) => r.code)), tone: "warning" });
  else if (made.length) writes.saySaved(made, host, reply.value?.within);
}
