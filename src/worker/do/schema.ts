// The Screen object's storage schema, and the shared `applySteps` every object's numbered steps run through
// Each step checks the data's shape and writes only what is still old, and every
// step runs on every wake whatever the stored version: a rollback that wrote old-shape data under a newer version is
// repaired by the next deploy.
import { shown } from "../../shared/contract/requests.ts";
import { ITEM_KINDS, type ItemKind, LINK_PURPOSES } from "../../shared/protocol.ts";
import {
  holdsFlags,
  type ItemDraft,
  type ItemRef,
  kindOf,
  launchIndex,
  shownFault,
  validExtra,
  validLibraryRef,
  withIds,
} from "../items.ts";
import { validChoices } from "../machine/pairing.ts";
import { codeRemovals, PRE_APPROVAL, purgeEffects, TOLD } from "../machine/step.ts";
import type { Effect, FileRef, Machine, StagedRow } from "../machine.ts";
import type { LinkRecord } from "../seams/open-path/links.ts";
import { idemRepair } from "../seams/pairing/idem.ts";
import type { Meta } from "../views.ts";
import type { Kv } from "./ledger.ts";
import type { RecordKv } from "./records.ts";

export const SCHEMA_KEY = "schemaVersion";
/** Version 1 had no key: a session held one `file`, and a link record had no `item`. */
export const SCHEMA_VERSION = 12;

type Session = NonNullable<Machine["session"]>;
type V1Session = Omit<Session, "items" | "minted"> & { file: FileRef; mints: number };
/** Versions 2 and 3: `mints` counted extra links, session-wide (2) or per item (3); the launch item's first was free. */
type OldMints = Omit<Session, "minted"> & { mints: number | number[] };
/** Versions 1 to 5: no item ids, no `shown`, no `seq`. */
type PreRemote = Omit<Session, "items" | "shown" | "seq"> & {
  items: (ItemDraft & { id?: string })[];
  shown?: unknown;
  seq?: unknown;
};

/** A link record before step 12 named its item by index (`item`), or before step 2 named none. */
type OldLink = Omit<LinkRecord, "item" | "itemId"> & { item?: number; itemId?: string };

/** One numbered step: `now` is the wake's clock, for a step that has to stamp a change. */
type Step = (kv: Kv, now: number) => void;

/** Exported for the rollback test, which runs the steps of the version before over a newer object. */
export const STEPS: Record<number, Step> = {
  // 1 to 2: the session holds a list; the one file becomes a one-item list, and every link served item 0.
  2: (kv) => {
    const m = kv.get<Omit<Machine, "session"> & { session: V1Session | Machine["session"] }>("machine");
    if (m?.session && "file" in m.session) {
      const { file, ...rest } = m.session;
      kv.put("machine", { ...m, session: { ...rest, items: [{ kind: "file", ...file }] } });
    }
    const links = kv.get<OldLink[]>("links");
    if (links?.some((r) => r.item === undefined && r.itemId === undefined)) {
      kv.put(
        "links",
        links.map((r) => (r.item === undefined && r.itemId === undefined ? { item: 0, ...r } : r)),
      );
    }
  },
  // 2 to 3: the mint count is per item. The session-wide count stands for every item, so none gains a mint.
  3: (kv) => {
    const m = kv.get<Omit<Machine, "session"> & { session: OldMints | null }>("machine");
    const s = m?.session;
    if (s && typeof s.mints === "number" && isItemList(s.items)) {
      const count = s.mints;
      kv.put("machine", { ...m, session: { ...s, mints: s.items.map(() => count) } });
    }
  },
  // 3 to 4: `minted` counts every link per item, the first included, so each item's first is free alike. The launch
  // item's free first was not in \`mints\`: add it.
  4: (kv) => {
    const m = kv.get<Omit<Machine, "session"> & { session: OldMints | Session | null }>("machine");
    const s = m?.session;
    if (s && "mints" in s && Array.isArray(s.mints) && isItemList(s.items)) {
      const { mints, ...rest } = s;
      const launch = launchIndex(s.items);
      kv.put("machine", { ...m, session: { ...rest, minted: mints.map((n, i) => (i === launch ? n + 1 : n)) } });
    }
  },
  // 4 to 5: a link record keeps the view-link audit state: the foreign IP hashes already audited, and whether a
  // refusal was. An old record has audited neither.
  5: (kv) => {
    const links = kv.get<(Omit<LinkRecord, "ips" | "refused"> & Partial<LinkRecord>)[]>("links");
    if (links?.some((r) => r.ips === undefined || r.refused === undefined)) {
      kv.put(
        "links",
        links.map((r) => ({ ips: [], refused: false, ...r })),
      );
    }
  },
  // 5 to 6: every item holds an `id`, and the session a `shown` and a `seq` per sender. Ids follow the stored order,
  // the order approval froze. A `shown` that names no file of this list or a page outside it becomes null, and so does
  // any `shown` once the list is renumbered, since its id may now name another item.
  6: (kv) => {
    const m = kv.get<Omit<Machine, "session"> & { session: PreRemote | null }>("machine");
    const s = m?.session;
    if (!m || !s || !isItemList(s.items)) return;
    const hasIds = s.items.every((i) => typeof i.id === "string");
    const items = withIds(s.items);
    const shownOk =
      s.shown === null || (hasIds && validShown(s.shown, items, { mode: m.mode, kind: m.pairing?.kind ?? null }));
    const seqOk = isSeq(s.seq);
    if (hasIds && shownOk && seqOk) return;
    const seq = seqOk ? s.seq : { phone: 0, screen: 0 };
    kv.put("machine", { ...m, session: { ...s, items, shown: shownOk ? s.shown : null, seq } });
  },
  // 6 to 7: the machine counts its applied changes in `v`, which every view carries. Missing, or not a whole number,
  // it starts again at 0.
  7: (kv) => {
    const m = kv.get<Omit<Machine, "v"> & { v?: unknown }>("machine");
    if (m && !Number.isSafeInteger(m.v)) kv.put("machine", { ...m, v: 0 });
  },
  // 7 to 8: the live pick, kinds and conversion flags, upload progress, the start clock and the link origin.
  8: (kv, now) => {
    const meta = kv.get<Omit<Meta, "linkOrigin"> & { linkOrigin?: unknown }>("meta");
    if (meta && meta.linkOrigin !== "file" && meta.linkOrigin !== "main")
      kv.put("meta", { ...meta, linkOrigin: "file" });
    const m = kv.get<Machine>("machine");
    const repaired = m && repairMachine(m, now);
    if (m && repaired && repaired !== m) kv.put("machine", repaired);
    const endedNow = m?.state !== "ended" && repaired?.state === "ended";
    // The end's effects need the object (audit, Directory, R2, sockets): it runs them on wake and deletes this.
    if (m && endedNow) kv.put(CORRUPT_END_KEY, corruptEndOf(m));
    // A purpose this build does not know fails closed, so a record from a rolled-back build is never served.
    const purposes: readonly string[] = LINK_PURPOSES;
    const dead = (r: LinkRecord) => endedNow || !purposes.includes(r.purpose);
    const links = kv.get<LinkRecord[]>("links");
    if (links?.some((r) => !r.revoked && dead(r))) {
      kv.put(
        "links",
        links.map((r) => (r.revoked || !dead(r) ? r : { ...r, revoked: true })),
      );
    }
  },
  // 8 to 9: a stored code no longer carries `consumed`.
  9: (kv) => {
    const m = kv.get<Machine>("machine");
    const held = m?.codes && typeof m.codes === "object" ? m.codes : null;
    const old = (c: unknown) => typeof c === "object" && c !== null && "consumed" in c;
    if (!m || !held || !(old(held.current) || old(held.previous))) return;
    const strip = <C extends object | null>(c: C): C => {
      if (!old(c)) return c;
      const { consumed: _, ...rest } = c as object & { consumed?: unknown };
      return rest as C;
    };
    kv.put("machine", { ...m, codes: { current: strip(held.current), previous: strip(held.previous) } });
  },
  // 9 to 10: a pairing holds the files its phone added, `staged`. A pairing from before has none; a list that is not an
  // array of whole rows keeps only its whole rows (a dropped row's object is left to the hourly sweep).
  10: (kv) => {
    const m = kv.get<Machine>("machine");
    const p = m?.pairing;
    if (!m || !p) return;
    const held: unknown = p.staged;
    if (Array.isArray(held) && held.every(validStaged)) return;
    kv.put("machine", { ...m, pairing: { ...p, staged: Array.isArray(held) ? held.filter(validStaged) : [] } });
  },
  // 10 to 11: `shown` may carry `step` and `steps`. One that does not pass the shape check again (a step or count out
  // of bounds, a stray key) becomes null; the screen's next report restores it.
  11: (kv) => {
    const m = kv.get<Machine>("machine");
    const s = m?.session;
    if (!m || !s?.shown || !isItemList(s.items)) return;
    if (validShown(s.shown, s.items, { mode: m.mode, kind: m.pairing?.kind ?? null })) return;
    kv.put("machine", { ...m, session: { ...s, shown: null } });
  },
  // 11 to 12: a link record names its item by id, not by index. A stored index is read against the stored list; a record
  // whose index names no file there fails closed (revoked), never another item. `item` stays, as -1, for a rolled-back build.
  12: (kv) => {
    const links = kv.get<OldLink[]>("links");
    if (!links?.some((r) => typeof r.itemId !== "string")) return;
    const items = kv.get<Machine>("machine")?.session?.items;
    kv.put(
      "links",
      links.map(({ item, ...r }) => {
        if (typeof r.itemId === "string") return r;
        const held = typeof item === "number" && Array.isArray(items) ? items[item] : undefined;
        return held?.kind === "file"
          ? { ...r, item: -1, itemId: held.id }
          : { ...r, item: -1, itemId: "", revoked: true };
      }),
    );
  },
};

const validStaged = (r: unknown): r is StagedRow => {
  const row = r as Partial<StagedRow> | null;
  return (
    typeof row === "object" &&
    row !== null &&
    typeof row.id === "string" &&
    typeof row.ref === "string" &&
    typeof row.name === "string" &&
    typeof row.type === "string" &&
    kindOf(row.type) !== null &&
    Number.isSafeInteger(row.size) &&
    typeof row.ready === "boolean"
  );
};

const isNullableInt = (v: unknown): boolean => v === null || Number.isSafeInteger(v);
/** A list of objects: the older steps read items only then, and step 8 ends a session holding anything else. */
const isItemList = (v: unknown): boolean => Array.isArray(v) && v.every((i) => typeof i === "object" && i !== null);
const KINDS: readonly unknown[] = ITEM_KINDS;

/**
 * Every running state of a module (`mod:<item id>`), whichever version wrote it: gone with its session, since item ids
 * repeat and the next session's item would find it.
 */
export function modulePurge(kv: RecordKv): void {
  for (const [key] of [...kv.list({ prefix: "mod:" })]) kv.delete(key);
}

/** What a corrupt end leaves for the Screen object to run on wake, under CORRUPT_END_KEY. */
export const CORRUPT_END_KEY = "corruptEnd";
export interface CorruptEnd {
  sessionId: string | null;
  effects: Effect[];
}

/**
 * The end's effects from the machine before repair, read defensively since it is the corrupt one: the push first, as at
 * every end, then its codes leave the Directory, a guest's file is deleted at once rather than at the sweep, and the
 * audit row.
 */
function corruptEndOf(m: Machine): CorruptEnd {
  const items: unknown = m.session?.items;
  const objects = Array.isArray(items) ? items.filter((i) => typeof i === "object" && i !== null) : [];
  const readable = { ...m, session: m.session && { ...m.session, items: objects } } as Machine;
  const codes = m.codes && typeof m.codes === "object" ? m.codes : { current: null, previous: null };
  return {
    sessionId: typeof m.pairing?.sessionId === "string" ? m.pairing.sessionId : null,
    effects: [TOLD, ...codeRemovals(codes), ...purgeEffects(readable), { fx: "audit", type: "ended", actor: "system" }],
  };
}

const validUpload = (v: unknown): boolean => {
  const u = v as { bytes?: unknown; total?: unknown } | null;
  return (
    u === null ||
    (typeof u === "object" &&
      Object.keys(u).length === 2 &&
      Number.isSafeInteger(u.bytes) &&
      Number.isSafeInteger(u.total) &&
      (u.bytes as number) >= 0 &&
      (u.bytes as number) <= (u.total as number))
  );
};

/**
 * A stored item the build can serve: a link, a file and, from the library, one with a well-formed ref. An item of any
 * other kind, or a file of a type with no viewer here (own keys only, so "constructor" is no type), is a later version's:
 * with an id and a title or name it is kept and shown as a card, since refusing it would end the session of a whole
 * room after a rollback.
 */
const servableItem = (i: unknown): boolean => {
  if (typeof i !== "object" || i === null) return false;
  const item = i as Record<string, unknown>;
  if (item.kind === "link") return true;
  const card = (label: unknown) => typeof item.id === "string" && item.id !== "" && typeof label === "string";
  if (item.kind !== "file") return typeof item.kind === "string" && card(item.title);
  if (typeof item.type !== "string" || (kindOf(item.type) === null && !card(item.name))) return false;
  return item.source !== "library" || (typeof item.ref === "string" && validLibraryRef(item.ref));
};

/** Step 8 over one stored machine: the same object when nothing is old, so the caller writes only a change. */
function repairMachine(m: Machine, now: number): Machine {
  let next = m;
  const p = m.pairing;
  if (p) {
    const choices = validChoices(p.choices, p.match) ? p.choices : null;
    // A claim still waiting on its pick, live or demo, with no valid choices could never confirm: it ends rather than
    // strand the phone. Every other pairing counts as confirmed unless it is a valid one waiting on its pick: one from
    // before the pick was paired under the passive match, and refusing it would strand an approved talk.
    const awaiting = PRE_APPROVAL.includes(m.state) && p.confirmed === false;
    if (awaiting && choices === null) return endCorrupt(m, now);
    const confirmed = !awaiting;
    const phoneSession = typeof p.phoneSession === "string" ? p.phoneSession : null;
    if (confirmed !== p.confirmed || choices !== p.choices || phoneSession !== p.phoneSession) {
      next = { ...next, pairing: { ...p, confirmed, choices, phoneSession } };
    }
  }
  if (!validUpload(m.upload ?? null) || m.upload === undefined) next = { ...next, upload: null };
  const s = m.session;
  if (!s) return next;
  // Items the build cannot serve (a malformed library ref, a type that is no text, no list at all) end the session.
  if (!Array.isArray(s.items) || !s.items.every(servableItem)) return endCorrupt(next, now);
  const items = s.items.map((i) => {
    // A card stays as it was stored, and so do flags with more beside them: the later version finds them whole.
    const kind = i.kind === "file" ? kindOf(i.type) : null;
    if (i.kind !== "file" || kind === null) return i;
    const show = i.show !== undefined && KINDS.includes(i.show) ? i.show : kind;
    const derived = holdsFlags(i.derived) ? i.derived : null;
    return show === i.show && derived === i.derived ? i : { ...i, show, derived };
  });
  const extraOk =
    s.extra !== null &&
    typeof s.extra === "object" &&
    !Array.isArray(s.extra) &&
    Object.values(s.extra).every((e) => validExtra(e));
  const clock = (v: unknown) => (isNullableInt(v) ? (v as number | null) : null);
  const session = {
    ...s,
    items: items.every((i, n) => i === s.items[n]) ? s.items : items,
    extra: extraOk && s.extra ? s.extra : {},
    firstShownAt: clock(s.firstShownAt ?? null),
    startedAt: clock(s.startedAt ?? null),
    startBy: clock(s.startBy ?? null),
  };
  const same =
    session.items === s.items &&
    session.extra === s.extra &&
    session.firstShownAt === s.firstShownAt &&
    session.startedAt === s.startedAt &&
    session.startBy === s.startBy;
  return same ? next : { ...next, session };
}

/**
 * The end `endSession` makes. Step 8 revokes the links; the effects that need the object (the audit row, the codes'
 * removal, the push, the demo slot) run on wake from CORRUPT_END_KEY, and the alarm it arms closes an object with no
 * socket.
 */
const endCorrupt = (m: Machine, now: number): Machine => ({
  ...m,
  state: "ended",
  codes: { current: null, previous: null },
  pairing: m.pairing && {
    ...m.pairing,
    listed: [],
    staged: [],
    userId: null,
    phoneSession: null,
    passHash: null,
    confirmed: true,
    choices: null,
  },
  session: null,
  upload: null,
  uploadAt: null,
  offerAt: null,
  endedAt: now,
  endReason: "error",
  // With no socket the object closes at its next alarm; an open screen reads "ended" and asks for a new code.
  closeAt: m.sockets === 0 ? now : null,
});

const validShown = (v: unknown, items: readonly ItemRef[], view: Parameters<typeof shownFault>[2]): boolean => {
  const parsed = shown.safeParse(v);
  return parsed.success && shownFault(items, parsed.data, view, true) === null;
};

const isSeq = (v: unknown): v is Session["seq"] => {
  const seq = v as Session["seq"] | null | undefined;
  return Number.isSafeInteger(seq?.phone) && Number.isSafeInteger(seq?.screen);
};

/**
 * Runs every numbered step up to `version`, then records it. Shared by every object that keeps a `schemaVersion`.
 * The stored version only rises: an older deploy after a newer one never lowers it.
 */
export function applySteps(kv: Kv, steps: Record<number, Step>, version: number, now = Date.now()): void {
  for (let v = 2; v <= version; v++) steps[v]?.(kv, now);
  const stored = kv.get<number>(SCHEMA_KEY);
  if (!Number.isSafeInteger(stored) || (stored as number) < version) kv.put(SCHEMA_KEY, version);
}

/**
 * Brings stored state to SCHEMA_VERSION's shape. A fresh object (no `meta`) is written at the current version by
 * `create`. `now` stamps an end a step makes; the idempotency rows are shape-checked by their adapter.
 */
export function migrate(kv: Kv, now = Date.now()): void {
  if (kv.get("meta") === undefined) return;
  applySteps(kv, STEPS, SCHEMA_VERSION, now);
  idemRepair(kv, now);
}
