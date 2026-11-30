// The library's half of an approve (flow: Present from the library): what conversion already made of each approved
// file, a conversion started for one that has none, and the last-presented stamp. Nothing here can fail the approve.
import type { DerivedFlags, PhoneItemExtra } from "../../shared/protocol.ts";
import { dbOf } from "../auth/db.ts";
import { convertDepsFor } from "../convert/deps.ts";
import { type DerivedRow, outputsSchema, readRun } from "../convert/results.ts";
import { startConversion } from "../convert/start.ts";
import type { Env } from "../env.ts";
import { type ItemDraft, validExtra } from "../items.ts";
import { libDbOf, markPresented } from "./store.ts";

/** A library file version as an item's ref names it: `<id>:<version>`. */
interface Version {
  fileId: string;
  version: number;
}

const versionOf = (ref: string): Version => {
  const [fileId = "", version = ""] = ref.split(":");
  return { fileId, version: Number(version) };
};

/** The flags and phone extras of a finished conversion, or null for a row that is not done or not readable. */
export function convertedOf(row: DerivedRow): { derived: DerivedFlags; extra: PhoneItemExtra } | null {
  if (row.status !== "done" || row.outputs === null) return null;
  try {
    const outputs = outputsSchema.parse(JSON.parse(row.outputs));
    const fonts: unknown = row.fonts_missing === null ? [] : JSON.parse(row.fonts_missing);
    const extra = { notes: row.has_notes === 1, fontsMissing: fonts };
    return {
      derived: {
        slides: outputs.groups.slides,
        pdf: outputs.groups.pdf,
        pages: row.pages,
        motion: row.has_motion === 1,
      },
      extra: validExtra(extra) ? extra : { notes: extra.notes, fontsMissing: [] },
    };
  } catch {
    return null;
  }
}

/**
 * The approved library files with their `derived` flags when converted, their phone extras by ref, and the versions
 * that have no conversion row at all. Reads only: nothing starts until the approve has committed.
 */
export async function prepareItems(env: Env, items: readonly ItemDraft[]) {
  const extra: Record<string, PhoneItemExtra> = {};
  const missing: Version[] = [];
  const db = dbOf(env.DB);
  const out: ItemDraft[] = [];
  for (const item of items) {
    if (item.kind !== "file" || item.source !== "library") {
      out.push(item);
      continue;
    }
    const v = versionOf(item.ref);
    const row = await readRun(db, v.fileId, v.version, "library").catch(() => null);
    const done = row ? convertedOf(row) : null;
    // Every version not done goes to the start; claimRun's WHERE is the one rule for which rows may run again.
    if (!done) missing.push(v);
    if (done) extra[item.ref] = done.extra;
    out.push(done ? { ...item, derived: done.derived } : item);
  }
  return { items: out, extra, missing };
}

/** After the response: each version not converted asks to start (inert while the converter is off). */
export function startMissing(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  userId: string,
  missing: readonly Version[],
): void {
  for (const v of missing) {
    // startConversion catches its own errors, not those of building its deps.
    const start = (async () =>
      startConversion(convertDepsFor(env), {
        ownerKind: "library",
        fileId: v.fileId,
        version: v.version,
        profile: "full",
        scope: userId,
        target: { kind: "library", userId },
      }))().catch((e) => console.error(JSON.stringify({ evt: "convert_start_error", error: String(e) })));
    ctx.waitUntil(start);
  }
}

/** The approved files are the owner's last presented. Best effort: the screen already has them. */
export async function stampPresented(
  env: Env,
  userId: string,
  items: readonly ItemDraft[],
  now: number,
): Promise<void> {
  const ids = items.flatMap((i) => (i.kind === "file" && i.source === "library" ? [versionOf(i.ref).fileId] : []));
  if (ids.length === 0) return;
  const db = libDbOf(env.DB);
  await db.batch(markPresented(db, userId, ids, now)).catch(() => console.error("mark_presented_failed"));
}
