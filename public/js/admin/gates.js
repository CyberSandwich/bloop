// Public pages in the Settings tab: the steps before each of their two switches, each with the day it was done, and the switch
// itself under them. The server says which steps still hold a switch, and what else does (GET /api/admin/status).
import { action, card, chip, note, row } from "../auth/cards.js";
import { ADMIN } from "../core/copy-admin.js";
import { GATES, STEP_GATES as T } from "../core/copy-gates.js";
import { styled } from "../core/sheet.js";
import { el } from "../core/ui.js";
import { labeled } from "../page/sheet-parts.js";
import { dateLabel } from "../shared/date.js";
import { DAY_MS } from "../shared/units.js";
import { change } from "./kit.js";

/**
 * What the cards read of the status.
 * @typedef {{publicSteps: Record<string, string | null>, publicNoticeDays: number, publicNeeds: string[],
 *   publicFilesNeeds: string[], publicTold: {state: "on" | "busy" | "off", files: boolean} | null, switches: {name: string, value: string}[]}} Status
 */

/** The switches of these cards, which the list of every switch leaves out. */
export const OWN_SWITCHES = GATES.map((g) => g.setting);

/** A day as the server keeps it (YYYY-MM-DD, UTC), in words. @param {string} day @param {number} [later] days */
const inWords = (day, later = 0) => dateLabel(Date.parse(day) + later * DAY_MS, { year: true, timeZone: "UTC" });

/** Both cards; the one for files comes once pages are on. @param {Status} s @param {() => Promise<unknown>} again draws the tab as it then is */
export function gateCards(s, again) {
  void styled("/css/page.css");
  const isOn = (/** @type {string} */ name) => s.switches.some((sw) => sw.name === name && sw.value === "on");
  const [pagesOn, filesOn] = [isOn("public"), isOn("public_files")];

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
   * @param {Pick<Parameters<typeof change>[0], "title" | "line" | "action" | "rose" | "fields" | "fails" | "ends">} words
   */
  const write = async (key, value, words) => {
    let reached = false;
    await change({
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
  };

  /** @param {typeof GATES[number]} gate @param {boolean} on @param {string[]} needs */
  const gateCard = (gate, on, needs) => {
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

    const missing = steps.filter(([key]) => !dayOf(key)).length;
    const stops = [
      ...(missing ? [T.missingSteps(missing)] : []),
      ...needs.flatMap((need) => {
        const day = dayOf(need);
        if (day) return [T.counting(inWords(day, s.publicNoticeDays))];
        return Object.hasOwn(gate.steps, need) ? [] : [T.needs[need] ?? need];
      }),
    ];
    // Pages off turns files off, and pages on again never opens them.
    const files = gate.setting === "public_files";
    const both = !files && filesOn;
    const told = toldOf(files, on);
    const turn = action(
      on ? T.off : T.on,
      files ? "admin-public-files" : "admin-public",
      () =>
        write(gate.setting, () => (on ? "off" : "on"), {
          title: on ? gate.offAsk : gate.onAsk,
          line: [on ? gate.offLine : gate.onLine, ...(both ? [T.both] : []), T.why].join(". "),
          action: on ? T.off : T.on,
          rose: on,
          fails: on ? { internal: T.late } : { gate_incomplete: T.refused },
          ends: ["gate_incomplete"],
        }),
      on ? "rose" : "primary",
    );
    // Shut, it can't be pressed: the lines beside it say why.
    turn.disabled = !on && stops.length > 0;
    const last = row({
      name: `${gate.title}: ${on ? ADMIN.on : ADMIN.off}`,
      key: gate.setting,
      line: told || (on ? gate.onLine : stops.length ? T.stops : T.ready),
      detail: both ? T.bothRow : files || on ? "" : T.leavesRow,
      end: [turn],
    });
    if (!on && stops.length)
      last.querySelector(".row-text")?.append(
        el(
          "ul",
          { class: "owner-stops" },
          stops.map((text) => el("li", {}, [text])),
        ),
      );
    return card(`g-${gate.setting}`, gate.title, [note(on ? gate.held : gate.line), ...steps.map(step), last]);
  };

  const [pages, files] = GATES;
  return [gateCard(pages, pagesOn, s.publicNeeds), ...(pagesOn ? [gateCard(files, filesOn, s.publicFilesNeeds)] : [])];
}
