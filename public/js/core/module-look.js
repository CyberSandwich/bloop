// What a module's row wears and is called. Few libraries hold one, so the nine icons and their words (module-icons.js) are
// fetched for a list that does, before it is drawn; that file puts them here as it loads.
/** @import {IconPart} from "../icon-part.js" */
import { ICONS } from "./icons.js";

/** @type {{icon: (id: string | undefined, name?: string) => IconPart[], words: (id: string | undefined, name: string) => string}} */
export const moduleLook = { icon: () => ICONS.file, words: () => "Module" };

/** Fetched where one of `files` is a module; never rejected: without it a module has the plain file's icon. @param {readonly {ext: string}[]} files */
export const dressModules = (files) =>
  files.some((f) => f.ext === "bloop") ? import("./module-icons.js").catch(() => null) : null;
