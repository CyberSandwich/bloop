// What must have happened before public pages open, and before files open on them: a day for each step, kept as a row of
// `setting` like the launch gates. The links gate stands at the switch `public`, the files gate at `public_files`. While
// a switch is on every step of its gate stands: none is taken back first. Pure: the settings and `now` come in.
import { DAY_MS } from "../../../public/js/shared/units.js";
import { PUBLIC_KINDS, type PublicKind } from "../../shared/public/manifest.ts";
import type { Settings } from "../settings.ts";
import { effectiveSwitch, SWITCHES } from "../spend/switches.ts";

/** The notice the terms and the privacy page promise before a change that matters. */
export const NOTICE_DAYS = 30;

/** Each step's key in `setting`, and how many days ago it must be at least. */
const GATES = {
  links: {
    "gate.links.illegal": 0, // the illegal content assessment, signed
    "gate.links.access": 0, // the children's access assessment, signed
    "gate.links.children": 0, // the children's risk assessment, signed
    "gate.links.data": 0, // the data protection assessment, signed
    "gate.links.measures": 0, // a line for each measure of the Code in force
    "gate.links.terms": 0, // terms and privacy for pages are live
    "gate.links.notice": 0, // the notice is over: NOTICE_DAYS after the mail, or the day nobody was found to be owed one
    "gate.links.reports": 0, // a report from the form reached an admin's mail
    "gate.links.check": 0, // the link check answered, and hid a listed test address
  },
  files: {
    "gate.files.illegal": 0,
    "gate.files.access": 0,
    "gate.files.children": 0,
    "gate.files.data": 0,
    "gate.files.measures": 0,
    "gate.files.terms": 0, // the part on files and hashes is live
    "gate.files.notice": NOTICE_DAYS, // the mail about files went to members
    "gate.files.c9": 0, // a provider for measure C9 answered a real test
    "gate.files.c14": 0, // a provider for measure C14 answered a real test
    "gate.files.help": 0, // the help page for children and parents is live
  },
} as const;
type Gate = keyof typeof GATES;

export const isGateDay = (key: string): boolean => Object.values(GATES).some((days) => Object.hasOwn(days, key));

/** Whether `value` is a day as it is kept (YYYY-MM-DD, UTC) that has begun: what an admin may write for a step. */
export function isPastDay(value: string, now: number): boolean {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : Number.NaN;
  // Some engines roll 31 February over into March.
  return at <= now && new Date(at).toISOString().startsWith(value);
}

const ALL_STEPS: Readonly<Record<string, number>> = { ...GATES.links, ...GATES.files };

/** Whether `day` makes the step `key` done. An unreadable day counts as none. */
export const stepStands = (key: string, day: string | undefined, now: number): boolean =>
  isPastDay(day ?? "", now - (ALL_STEPS[key] ?? 0) * DAY_MS);

/** The steps of a gate that are not done, by key; empty when it is met. */
export const missingFor = (gate: Gate, settings: Settings, now: number): string[] =>
  Object.keys(GATES[gate]).filter((key) => !stepStands(key, settings[key], now));

/** Every step of both gates with its day, null while it has none. */
export const stepDays = (settings: Settings): Record<string, string | null> =>
  Object.fromEntries(Object.keys(ALL_STEPS).map((key) => [key, settings[key] ?? null]));

export type PagesSwitch = "public" | "public_files";
/** What the rows of both switches say, as one text: of settings read before, and in SQL of the rows as they are. */
export const saidIn = (settings: Settings): string =>
  JSON.stringify([settings.public ?? null, settings.public_files ?? null]);
export const SAID = `SELECT json_array((SELECT value FROM setting WHERE key = 'public'),
  (SELECT value FROM setting WHERE key = 'public_files')) AS said`;
/** The switch a step belongs to. */
export const switchOfStep = (key: string): PagesSwitch => (Object.hasOwn(GATES.links, key) ? "public" : "public_files");

/** What pages cannot be on without: their bucket and address, and figures for the brake on what visitors cost. */
const NEEDED = ["PUBLIC_PAGES", "PUBLIC_PAGES_ORIGIN", "CF_ANALYTICS_TOKEN"] as const;

type Vars = Readonly<Record<string, unknown>>;
const heldAt = (env: object, name: PagesSwitch, row: string | undefined): string => {
  const held = (env as Vars)[SWITCHES[name].var];
  return effectiveSwitch(name, typeof held === "string" ? held : undefined, row);
};
const inForce = (env: object, name: PagesSwitch, row: string | undefined): boolean => heldAt(env, name, row) === "on";
/** The variable that would keep the switch from `value` whatever its row says. */
const floorOf = (env: object, name: PagesSwitch, value: string): string[] =>
  heldAt(env, name, value) === value ? [] : [SWITCHES[name].var];

/** The pages stand at the app's own address, where the public Worker answers through a binding (forward.ts). */
export const sameAddress = (env: object): boolean => {
  const { PUBLIC_PAGES_ORIGIN: pages, PUBLIC_ORIGIN: app } = env as Vars;
  return typeof pages === "string" && typeof app === "string" && URL.canParse(app) && new URL(app).origin === pages;
};
const needed = (env: object): string[] =>
  [...NEEDED, ...(sameAddress(env) ? ["PUBLIC_SITE"] : [])].filter((need) => !(env as Vars)[need]);

/**
 * `owner`: pages for the admins' accounts alone (only.ts), with every kind of item. `on`: for everybody, once the whole
 * gate stands, and only at an address of their own: at the app's they would share its name and its sign-in.
 */
export function pagesMode(env: object, settings: Settings): "on" | "owner" | "off" {
  const value = heldAt(env, "public", settings.public);
  if (value === "on") return sameAddress(env) ? "off" : "on";
  return value === "owner" ? "owner" : "off";
}

/** What still keeps a switch from `on`, by name; it goes on only when this is empty. Files need the pages on. */
export const refusesOn = (env: object, name: PagesSwitch, settings: Settings, now: number): string[] =>
  name === "public"
    ? [
        ...missingFor("links", settings, now),
        ...needed(env),
        ...(sameAddress(env) ? ["PUBLIC_PAGES_ORIGIN"] : []),
        ...floorOf(env, "public", "on"),
      ]
    : [
        ...missingFor("files", settings, now),
        ...(inForce(env, "public", settings.public) ? [] : ["public"]),
        ...floorOf(env, "public_files", "on"),
      ];

/** What still keeps `public` from `owner`, where nobody but an admin has a page: what it runs on, and no step of a gate. */
export const refusesOwner = (env: object): string[] => [...needed(env), ...floorOf(env, "public", "owner")];

/** The kinds that are open, for every `kinds` of the public pages: links alone until an admin opens files as well. */
export const openKinds = (env: object, settings: Settings, now: number): readonly PublicKind[] =>
  pagesMode(env, settings) === "owner" ||
  (inForce(env, "public_files", settings.public_files) && missingFor("files", settings, now).length === 0)
    ? PUBLIC_KINDS
    : ["link"];
