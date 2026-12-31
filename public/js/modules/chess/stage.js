// Chess on the big screen. Its board can be played on only where `see` hands it moves: on the owner's own device.
/** @import {View} from "../view.js" */
/** @import {Act} from "./rules.js" */
/** @import {Seen} from "./result.js" */
import { table } from "./table.js";

/** @type {View<Seen, Act>} */
export default { mount: (host, io) => table(host, io) };
