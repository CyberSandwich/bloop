// "New Module": one row for each kind of module, and behind a kind with variants its presets. Each is made into a module
// file in the browser and sent down the ordinary upload, so the server checks it like any other file. Module code: loaded
// only while modules are open to the member (menus.js, phone/new-module.js).
/** @import {MenuItem} from "../core/menu.js" */
import { M } from "../core/copy-library-menus.js";
import { moduleIcon } from "../core/module-icons.js";
import { toast } from "../core/toast.js";
import { writeFile } from "../modules/game.js";
import { MODULES } from "../modules/index.js";
import { LIBRARY_ICONS } from "./icons.js";
import { MENU_ICONS } from "./menu-icons.js";
import { destOf } from "./places.js";
import { store } from "./state.js";

export const NEW_MODULE = M.newModule;

/** `base.bloop`, numbered past the names the folder holds, so a second New never asks to replace the first. @param {string} base @param {string | null} folder */
function freeName(base, folder) {
  const held = new Set((store.get().tree?.kids.get(folder) ?? []).map((i) => i.name.toLowerCase()));
  let name = `${base}.bloop`;
  for (let n = 2; held.has(name.toLowerCase()); n++) name = `${base} ${n}.bloop`;
  return name;
}

/** Where a made file goes from the Library: down its ordinary upload. @param {File} file @param {string | null} folder */
async function intoLibrary(file, folder) {
  // Not at the top: adding.js wires the page's pickers as it loads.
  const { intake } = await import("./adding.js");
  intake.take([file], folder, true);
}

/** What takes a made file. @typedef {(file: File, folder: string | null) => unknown} Take */

/** @param {string} id @param {{name: string, setup: unknown}} preset @param {Take} take @param {string} [to] the folder named, else the one in view */
async function makeModule(id, preset, take, to) {
  const folder = destOf(store.get(), to);
  try {
    const rules = (await MODULES[id]?.rules())?.default;
    const text = rules ? writeFile(rules, preset.setup) : null;
    if (text === null) throw new Error("the module made no file");
    await take(new File([text], freeName(preset.name, folder), { type: "application/json" }), folder);
  } catch (error) {
    console.error("new module failed", error);
    toast({ title: "Couldn't Make the File", body: preset.name, tone: "error" });
  }
}

/** An item that leads on to `items`: its glyph leads, so that the chevron trails at the row's end. @param {string} label @param {MenuItem["glyph"]} glyph @param {MenuItem[]} items @returns {MenuItem} */
const leads = (label, glyph, items) => ({
  label,
  ...(glyph ? { glyph } : {}),
  icon: LIBRARY_ICONS["chevron-right"],
  items,
  back: { label: M.back, icon: MENU_ICONS["arrow-left"] },
});

/**
 * A module's rows among the kinds. One preset, and each preset of a module whose presets are kinds of their own
 * (`apart`), is made at once; any other module has one row that opens its presets.
 * @param {string} id @param {(typeof MODULES)[string]} entry @param {Take} take @param {string} [to]
 * @returns {MenuItem[]}
 */
function rowsOf(id, entry, take, to) {
  const made = entry.presets.map((preset) => ({
    label: preset.name,
    icon: moduleIcon(id, preset.name),
    run: () => void makeModule(id, preset, take, to),
  }));
  return entry.apart || made.length === 1 ? made : [leads(entry.name, moduleIcon(id), made)];
}

/** The kinds, in the order of the modules' index. @param {Take} [take] @param {string} [to] */
export const newModuleItems = (take = intoLibrary, to = undefined) =>
  Object.entries(MODULES).flatMap(([id, entry]) => rowsOf(id, entry, take, to));

/** New Module as a row of another menu. @param {MenuItem["glyph"]} glyph @param {string} [to] the folder it goes into, else the one in view */
export const newModuleItem = (glyph, to) => leads(NEW_MODULE, glyph, newModuleItems(intoLibrary, to));
