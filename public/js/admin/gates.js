// Public pages in the Settings tab: their two switches, and folded under each, until it is on, the steps before it, each with
// the day it was done. The server says which steps still hold a switch, and what else does (GET /api/admin/status).
import { action, card, chip, row } from "../auth/cards.js";
import { sidesOf } from "../auth/sides.js";
import { ADMIN } from "../core/copy-admin.js";
import { GATES, STEP_GATES as T } from "../core/copy-gates.js";
import { styled } from "../core/sheet.js";
import { el } from "../core/ui.js";
import { I, labeled } from "../page/sheet-parts.js";
import { dateLabel } from "../shared/date.js";
import { DAY_MS } from "../shared/units.js";
import { change, folded, menu } from "./kit.js";

/**
 * What the cards read of the status.
 * @typedef {{publicSteps: Record<string, string | null>, publicNoticeDays: number, publicNeeds: string[],
 *   publicOwnerNeeds: string[], publicFilesNeeds: string[], publicTold: {state: "on" | "busy" | "off", files: boolean} | null,
 *   switches: {name: string, value: string, values: string[]}[]}} Status
 */

/** The switches of these cards, which the list of every switch leaves out. */
export const OWN_SWITCHES = GATES.map((g) => g.setting);

/** A day as the server keeps it (YYYY-MM-DD, UTC), in words. @param {string} day @param {number} [later] days */
const inWords = (day, later = 0) => dateLabel(Date.parse(day) + later * DAY_MS, { year: true, timeZone: "UTC" });

/** Both switches in one card; the one for files comes once pages are on. @param {Status} s @param {() => Promise<unknown>} again draws the tab as it then is */
export function gateCards(s, again) {
  void styled("/css/page.css");
  const isOn = (/** @type {string} */ name) => s.switches.some((sw) => sw.name === name && sw.value === "on");
  const [pagesOn, filesOn] = [isOn("public"), isOn("public_files")];
  const pagesValue = s.switches.find((sw) => sw.name === "public")?.value ?? "off";

  /** What visitors get where it is not what the switch says; nothing where that can't be read. @param {boolean} files @param {boolean} on */
  const toldOf = (files, on) => {
    const told = s.publicTold;
    if (!told) return "";
    const open = told.state === "on" && (!files || told.files);
    if (!on) return open ? T.toldOn : "";
    // Pages that are off or busy are said on their own card.
    if (files) return told.files || told.state === "off" ? "" : T.toldOff;
    return told.state === "off" ? T.toldOff : told.state === "busy" ? T.toldBusy : "";
  };

  /**
   * One change to a setting, then the tab as it is: also after one that was refused, which may have changed something.
   * @param {string} key @param {() => string} value
   * @param {Pick<Parameters<typeof change>[0], "title" | "line" | "action" | "rose" | "mark" | "fields" | "fails" | "ends">} words
   */
  const write = async (key, value, words) => {
    let reached = false;
    await change({
      mark: I.globe,
      ...words,
      method: "PUT",
      path: `/api/admin/settings/${key}`,
      body: () => ({ value: value() }),
      send: async (call) => {
        const res = await call();
        reached ||= res.ok || /** @type {string} */ (res.error) !== "reauth_required";
        return res;
      },
    });
    if (reached) await again();
    return reached;
  };

  /** @param {typeof GATES[number]} gate @param {boolean} on @param {string[]} needs */
  const gateRows = (gate, on, needs) => {
    const steps = Object.entries(gate.steps);
    const dayOf = (/** @type {string} */ key) => s.publicSteps[key] ?? null;
    // The one step that counts some days after its own: the day of the mail about files.
    const isMail = (/** @type {string} */ key) => key === "gate.files.notice";
    const dayLabel = (/** @type {string} */ key) =>
      isMail(key) ? T.daySent : key === "gate.links.notice" ? T.dayOver : T.day;

    const step = (/** @type {[string, [string, string]]} */ [key, [name, hint]]) => {
      const day = dayOf(key);
      if (!day) {
        const input = el("input", {
          class: "field",
          type: "date",
          max: new Date().toISOString().slice(0, 10),
          required: "",
        });
        const add = () =>
          write(key, () => input.value, {
            title: name,
            line: isMail(key) ? `${hint}. ${T.noticeLine(s.publicNoticeDays)}` : hint,
            action: T.save,
            mark: I["calendar-plus"],
            fields: [labeled(dayLabel(key), input)],
            fails: { switch_off_first: T.dayHeld },
          });
        return row({ name, key, line: hint, chips: [chip(T.missing)], end: [action(T.add, "admin-step-day", add)] });
      }
      const waits = needs.includes(key);
      const undo = () =>
        write(key, () => "0", {
          title: T.undoAsk(name),
          line: T.why,
          action: T.undo,
          mark: I["undo-2"],
          fails: { switch_off_first: T.held },
          ends: ["switch_off_first"],
        });
      return row({
        name,
        key,
        line: waits ? T.counts(inWords(day), inWords(day, s.publicNoticeDays)) : T.done(inWords(day)),
        chips: waits ? [chip(T.waiting)] : [],
        // A step stands while its switch is on.
        end: [!on && action(T.undo, "admin-step-undo", undo)],
      });
    };

    const done = steps.filter(([key]) => dayOf(key)).length;
    // A step with no day is counted on the fold; here stands what the steps don't say.
    const stops = needs.flatMap((need) => {
      const day = dayOf(need);
      if (day) return [T.counting(inWords(day, s.publicNoticeDays))];
      return Object.hasOwn(gate.steps, need) ? [] : [T.needs[need] ?? need];
    });
    const isHeld = done < steps.length || stops.length > 0;
    const files = gate.setting === "public_files";
    // Every change of pages turns files off, and pages on again never opens them.
    const both = !files && filesOn;
    const value = files ? (on ? "on" : "off") : pagesValue;
    const told = toldOf(files, value !== "off");
    /** What a press asks before it takes the switch to `to`. @param {string} to @returns {Parameters<typeof write>[2]} */
    const asks = (to) => ({
      title: to === "off" ? gate.offAsk : to === "owner" ? T.ownerAsk : gate.onAsk,
      line: [
        to === "off" ? gate.offLine : to === "owner" ? T.ownerLine : gate.onLine,
        ...(both ? [T.both] : []),
        T.why,
      ].join(". "),
      action: to === "off" ? T.off : T.on,
      // Members lose their pages, or everybody does.
      rose: to === "off" || value === "on",
      fails: to === "off" ? { internal: T.late } : { gate_incomplete: T.refused },
      ends: ["gate_incomplete"],
    });
    const ownerNeeds = files || value === "owner" ? [] : s.publicOwnerNeeds;
    // A position that can't be taken can't be picked: the lines beside it say why.
    const shut = (/** @type {string} */ to) =>
      to !== value && ((to === "on" && isHeld) || (to === "owner" && ownerNeeds.length > 0));
    /** Two positions are the switch, three a menu. */
    const control = () => {
      if (files) {
        /** @type {[string, string][]} */
        const sides = ["off", "on"].map((v) => [v, T.values[v] ?? v]);
        const turn = (/** @type {string} */ to) => write(gate.setting, () => to, asks(to));
        return sidesOf(gate.title, "admin-public-files", sides, value, turn, shut);
      }
      const { pick, node } = menu(
        gate.title,
        (s.switches.find((sw) => sw.name === gate.setting)?.values ?? []).map((v) => [v, T.values[v] ?? v]),
        { "data-feature": "admin-public" },
      );
      pick.value = value;
      for (const option of pick.options) option.disabled = shut(option.value);
      pick.addEventListener("change", async () => {
        const to = pick.value;
        await write(gate.setting, () => to, asks(to));
        // Nothing sent: the switch still stands where it did. A change that was drew a new one.
        pick.value = value;
      });
      return node;
    };
    const shutLine = files || ownerNeeds.length ? T.stops : T.stopsAll;
    const first = row({
      name: gate.short,
      key: gate.setting,
      line: told || (value === "off" && stops.length ? shutLine : ""),
      end: [control()],
    });
    const held = [
      ...(on ? [] : stops),
      ...(ownerNeeds.length ? [T.ownerStops(ownerNeeds.map((n) => T.needs[n] ?? n).join(", "))] : []),
    ];
    if (held.length)
      first.querySelector(".row-text")?.append(
        el(
          "ul",
          { class: "owner-stops" },
          held.map((text) => el("li", {}, [text])),
        ),
      );
    if (on && done === steps.length) return [first];
    const count = ADMIN.checksDone(done, steps.length);
    return [first, folded(gate.setting, T.steps(gate.short), count, steps.map(step))];
  };

  const [pages, files] = GATES;
  return [
    card("g-public", pages.title, [
      ...gateRows(pages, pagesOn, s.publicNeeds),
      ...(pagesOn ? gateRows(files, filesOn, s.publicFilesNeeds) : []),
    ]),
  ];
}
