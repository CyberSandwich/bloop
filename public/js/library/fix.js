// A failed file's two ways out: Retry (the conversion again, POST /api/library/:id/retry, which meters and caps it) and Get
// Help (a mail both sides can read: what bloop said and what support needs to find the file, never the file itself).
/** @import {Item, Tree} from "./tree.js" */
import { createApi } from "../core/api.js";
import { F } from "../core/copy-library.js";
import { M } from "../core/copy-library-menus.js";
import { V } from "../core/copy-library-pane.js";
import { toast } from "../core/toast.js";
import { SUPPORT } from "../shared/errors.js";
import { sizeLabel } from "../shared/units.js";
import { register } from "./commands.js";
import { failLine, retries } from "./detail.js";
import { store } from "./state.js";

const api = createApi();

/** The file a command points at, else the one selected. @param {string | undefined} arg */
const failedOf = (arg) => {
  const s = store.get();
  const it = s.tree?.byId.get(arg ?? [...s.sel][0] ?? "");
  return it && it.status === "failed" && !retries.running.has(it.id) ? it : null;
};

/** The error code support reads: the fix the user was told, or ours. @param {Item} it */
const failCode = (it) => `convert_${it.code && it.code in V.failWhy ? it.code : "internal"}`;

/** Where an item sits, from the top: "All Files › Week 4". @param {Tree} tree @param {Item} it */
function placeOf(tree, it) {
  const names = [F.rootName];
  const up = [];
  for (
    let at = it.parent ? tree.byId.get(it.parent) : undefined;
    at;
    at = at.parent ? tree.byId.get(at.parent) : undefined
  )
    up.unshift(at.name);
  return [...names, ...up].join(" › ");
}

/** A time as the person reads it, with their time zone: field by field, as dateStyle beside timeZoneName throws. @param {number} ms */
const stamp = (ms) =>
  new Date(ms).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  });

/** The support mail's link for a failed file. @param {Tree} tree @param {Item} it @param {number} now */
export function supportLink(tree, it, now) {
  const code = failCode(it);
  const body = V.supportBody({
    saw: failLine(it),
    tries: retries.tried.get(it.id) ?? 0,
    name: it.name,
    kind: it.label,
    size: sizeLabel(it.bytes),
    where: placeOf(tree, it),
    uploaded: stamp(it.mod),
    now: stamp(now),
    code,
    ref: it.id,
  });
  return `mailto:${SUPPORT}?subject=${encodeURIComponent(V.supportSubject(it.name, code))}&body=${encodeURIComponent(body)}`;
}

/**
 * The card stays up while a retry runs; when it ends failed again, a toast says so only where the card is not on
 * screen (never over it).
 */
function watch() {
  /** Retries the list has shown converting: one that reads failed after that has run. @type {Set<string>} */
  const began = new Set();
  store.on(["tree"], (s) => {
    for (const id of [...retries.running]) {
      const it = s.tree?.byId.get(id);
      if (it?.status === "converting") began.add(id);
      if (it && it.status !== "converting" && !began.has(id)) continue;
      retries.running.delete(id);
      began.delete(id);
      const shown = document.querySelector(`.fm-fix [data-act="retry"][data-arg="${CSS.escape(id)}"]`);
      if (it?.status === "failed" && !shown) toast({ title: V.retryFailed, body: it.name, named: true, tone: "error" });
    }
  });
}

register([
  {
    id: "retry",
    label: M.cmd.retry,
    keys: [],
    when: (_s, arg) => failedOf(arg) !== null,
    async run(arg, host) {
      const it = failedOf(arg);
      if (!it) return;
      retries.running.add(it.id);
      retries.tried.set(it.id, (retries.tried.get(it.id) ?? 0) + 1);
      const answer = await api.call("POST", `/api/library/${it.id}/retry`, { body: {} });
      if (!answer.ok) {
        retries.running.delete(it.id);
        retries.tried.set(it.id, (retries.tried.get(it.id) ?? 1) - 1);
        toast({ title: V.retryRefused, body: V.retryLater, tone: "error" });
      }
      host.load();
    },
  },
  {
    id: "support",
    label: M.cmd.support,
    keys: [],
    when: (_s, arg) => failedOf(arg) !== null,
    run(arg) {
      const it = failedOf(arg);
      const { tree } = store.get();
      if (it && tree) location.href = supportLink(tree, it, Date.now());
    },
  },
]);
watch();
