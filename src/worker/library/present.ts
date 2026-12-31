// The library's half of an approve (flow: Present from the library): what conversion already made of each approved
// file, a conversion started for one that has none, and the last-presented stamp. Nothing here can fail the approve.
import type { PhoneItemExtra } from "../../shared/protocol.ts";
import { dbOf } from "../auth/db.ts";
import { isExt } from "../convert/contract.ts";
import { convertDepsFor } from "../convert/deps.ts";
import { convertedOf, readRun } from "../convert/results.ts";
import { startAsked } from "../convert/start.ts";
import { errorName } from "../cron.ts";
import type { Env } from "../env.ts";
import { type ItemDraft, ofLibrary } from "../items.ts";
import { userLibraryStub } from "../stubs.ts";
import { pictured } from "./link-store.ts";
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

/**
 * The approved library files with their `derived` flags when converted, their phone extras by ref, the versions that have
 * no conversion row at all, and which saved links have a picture. Reads only: nothing starts until the approve has committed.
 */
export async function prepareItems(env: Env, userId: string, items: readonly ItemDraft[]) {
  const extra: Record<string, PhoneItemExtra> = {};
  const missing: Version[] = [];
  const db = dbOf(env.DB);
  const out: ItemDraft[] = [];
  const links = items.flatMap((i) => (i.kind === "link" ? [i.ref] : []));
  const pics = await pictured(libDbOf(env.DB), userId, links).catch(() => new Set<string>());
  for (const item of items) {
    if (item.kind === "link" && pics.has(item.ref)) {
      out.push({ ...item, pic: true });
      continue;
    }
    if (item.kind !== "file" || item.source !== "library") {
      out.push(item);
      continue;
    }
    const v = versionOf(item.ref);
    const row = await readRun(db, v.fileId, v.version, "library").catch(() => null);
    const done = row ? convertedOf(row) : null;
    // Every version not done goes to the start, which decides which rows may run again (`startAsked`).
    if (!done && isExt(item.type)) missing.push(v);
    if (done) extra[item.ref] = done.extra;
    out.push(done ? { ...item, derived: done.derived } : item);
  }
  return { items: out, extra, missing };
}

/**
 * After the response: each version not converted asks to start (inert while the converter is off). One whose run ended
 * between `prepareItems` and the commit found no session to tell, and one that is refused has no end to tell: both are
 * told here. A later end is told as it comes.
 */
export function startMissing(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  userId: string,
  missing: readonly Version[],
): void {
  for (const v of missing) {
    const start = (async () => {
      const r = await startAsked(convertDepsFor(env), {
        ownerKind: "library",
        fileId: v.fileId,
        version: v.version,
        profile: "full",
        scope: userId,
        target: { kind: "library", userId },
      });
      if (r.state !== "queued") await userLibraryStub(env, userId).tellScreens(v.fileId, v.version);
    })().catch((e) => console.error(JSON.stringify({ evt: "convert_start_error", error: errorName(e) })));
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
  const ids = items.flatMap((i) => (ofLibrary(i) ? [versionOf(i.ref).fileId] : []));
  if (ids.length === 0) return;
  const db = libDbOf(env.DB);
  await db.batch(markPresented(db, userId, ids, now)).catch(() => console.error("mark_presented_failed"));
}
