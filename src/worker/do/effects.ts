// Applies the machine's effects, in order, for the Screen object. No Cloudflare types, so unit tests
// drive it with fakes. Each effect maps to one seam; the stubs are replaced by their modules.
import { FORMATS, isFormat } from "../../../public/js/shared/formats.js";
import type { LinkPurpose, LinkResponse } from "../../shared/protocol.ts";
import type { AuditEvent } from "../audit.ts";
import { libraryIdOf, ofLibrary } from "../items.ts";
import type { Effect, FileRef, Machine } from "../machine.ts";
import type { FileCategory, MetricEvent, Metrics } from "../metrics.ts";
import { idemPurge } from "../seams/pairing/idem.ts";
import type { CodeDirectory } from "../seams/pairing.ts";
import type { Meta } from "../views.ts";
import type { RecordKv } from "./records.ts";
import { CORRUPT_END_KEY, type CorruptEnd, modulePurge } from "./schema.ts";
import type { ScreenRow } from "./user-library-rules.ts";

/** Seams owned by later modules: the open path (links), file sources and guest drop (purge), the member's live screens. */
export interface SessionSeams {
  /** The member's UserLibrary hears of a live screen at approve and at its end, so a sign-out or a deletion can end it. */
  screenStarted(userId: string, row: ScreenRow): Promise<void>;
  screenEnded(userId: string, sessionId: string): Promise<void>;
  /** Mints a link for the session's item at `item`, sends `open` to the screen (not for a bundle), and answers it (null: nothing minted). */
  mint(purpose: LinkPurpose, item: number): Promise<LinkResponse | null>;
  revokeLinks(): Promise<void>;
  /**
   * Deletes a guest object and drops any in-memory access token. `file` is null when none was stored yet; `items`
   * limits it to those added files (`guest_item` ids), none named: everything of the session.
   */
  purge(input: {
    sessionId: string | null;
    file: FileRef | null;
    items?: readonly string[] | undefined;
  }): Promise<void>;
}

export interface EffectDeps {
  directory: Pick<CodeDirectory, "put" | "remove">;
  /** Keep a record before returning, in the caller's own synchronous step; the write to D1 comes later (records.ts). */
  audit: { record(e: AuditEvent): void };
  metrics: { record(e: MetricEvent): void } & Pick<Metrics, "activeWeek">;
  /** Resolves once D1 has the records kept so far, or failed to take one: then the alarm has it. */
  recorded(): Promise<void>;
  seams: SessionSeams;
  push(to: "screen" | "phone" | "both"): void;
  /** Close sockets and delete all storage. */
  deleteAll(): Promise<void>;
}

/** Why the Directory did not take a new code; null: it did, or none was drawn. */
export type LostCode = "collision" | "failed" | null;

export interface EffectContext {
  meta: Meta;
  prev: Machine;
  next: Machine;
  now: number;
}

function auditDetail(fx: Extract<Effect, { fx: "audit" }>, { prev, next }: EffectContext): AuditEvent["detail"] {
  const session = next.session ?? prev.session;
  const withFile = fx.type === "approved" || fx.type === "item.added" || fx.type === "ended";
  const withReason = fx.type === "canceled" || fx.type === "ended";
  // One row per session: the item names in one field, and the source of its files (a session has one source).
  // What was taken out was in it all the same.
  const all = [...(session?.items ?? []), ...(session?.taken?.out ?? []).map((k) => k.item)];
  const names = all.map((i) => (i.kind === "file" ? i.name : i.title)).join(", ");
  const file = session?.items.find((i) => i.kind === "file");
  const source = file?.kind === "file" ? file.source : session?.items.some(ofLibrary) ? "library" : null;
  return {
    ...(withFile && names ? { fileName: names } : {}),
    ...(withFile && source ? { source } : {}),
    ...(withReason && next.endReason ? { reason: next.endReason } : {}),
    ...(fx.cause ? { cause: fx.cause } : {}),
    ...(fx.type === "session.length" && next.session?.endsAt != null ? { endsAt: next.session.endsAt } : {}),
  };
}

/** The library's row for a live approved session: the files by id (not version), whose screen it is, and how it is labeled. */
function screenRowOf({ meta, next }: EffectContext, sessionId: string, bySession: string): ScreenRow {
  const items = next.session?.items ?? [];
  return {
    sessionId,
    screenRef: meta.screenRef,
    bySession,
    label: "a screen",
    fileIds: items.filter(ofLibrary).map((i) => libraryIdOf(i) ?? ""),
    startedAt: next.session?.approvedAt ?? 0,
  };
}

function categoryOf(type: FileRef["type"]): FileCategory {
  if (!isFormat(type)) return "other";
  const { kind, label } = FORMATS[type];
  if (label === FORMATS.pptx.label) return "powerpoint";
  if (kind === "image") return "picture";
  return kind === "pdf" || kind === "video" ? kind : "other";
}

/** The files this step let into the session. One put back by Undo was counted when it first came. */
function filesBrought(fx: Extract<Effect, { fx: "audit" }>, { prev, next }: EffectContext): FileRef["type"][] {
  if (fx.type !== "approved" && fx.type !== "item.added") return [];
  const was = fx.type === "approved" ? null : prev.session;
  const known = new Set([...(was?.items ?? []), ...(was?.taken?.out ?? []).map((k) => k.item)].map((i) => i.id));
  return (next.session?.items ?? []).flatMap((i) => (i.kind === "file" && !known.has(i.id) ? [i.type] : []));
}

/**
 * A failing write on the side must not stop the session from ending or the screen from updating. The log names the
 * `effect` alone: the error's own words can hold a file name.
 */
async function bestEffort(effect: string, write: Promise<void>): Promise<void> {
  try {
    await write;
  } catch {
    console.error(JSON.stringify({ evt: "record_failed", effect }));
  }
}

/**
 * Runs one effect so that its failure never skips those after it, which clear the screen and delete the files. The
 * failure is logged by the effect's name alone, and returned for a caller that must still answer it.
 */
export async function attempt(effect: string, run: () => Promise<unknown>): Promise<{ error: unknown } | null> {
  try {
    await run();
    return null;
  } catch (error) {
    console.error(JSON.stringify({ evt: "effect_failed", effect }));
    return { error };
  }
}

/** Runs each effect on its own, in order: one that throws never skips those after it. */
async function runEach(effects: readonly Effect[], run: (fx: Effect) => Promise<unknown>): Promise<void> {
  for (const fx of effects) {
    try {
      await run(fx);
    } catch {
      console.error(JSON.stringify({ evt: "effect_failed", effect: fx.fx }));
    }
  }
}

/**
 * The end step 8 made (schema.ts corruptEndOf): each effect on its own, so one that throws never skips the audit row
 * or the push, then the idempotency rows and a demo's slot. The marker goes only after every one was tried; an alarm
 * that dies midway is retried and runs them again.
 */
export async function finishCorruptEnd(
  kv: RecordKv,
  { m, meta, now }: { m: Machine | null; meta: Meta | null; now: number },
  deps: EffectDeps,
  releaseDemo: () => Promise<void>,
): Promise<void> {
  const pending = kv.get<CorruptEnd | null>(CORRUPT_END_KEY);
  if (pending === undefined) return;
  if (pending && m && meta) {
    const ctx = { meta, prev: m, next: m, now };
    // Before the effects: one that hangs, or an object put away in the middle, must not leave a game behind.
    modulePurge(kv);
    // The guest object is named by the session the corrupt machine held, apart from the repaired pairing.
    await runEach(Array.isArray(pending.effects) ? pending.effects : [], (fx) =>
      fx.fx === "purge"
        ? deps.seams.purge({ sessionId: pending.sessionId, file: fx.file })
        : runEffects([fx], ctx, deps),
    );
    idemPurge(kv);
    if (meta.mode === "demo") await bestEffort("demo.release", releaseDemo());
  }
  kv.delete(CORRUPT_END_KEY);
}

/**
 * Closes an object: the demo slot goes back best effort, so a Directory failure never skips closing the sockets or
 * clearing the alarm and storage.
 */
export async function closeObject(
  release: (() => Promise<void>) | null,
  sockets: Iterable<{ close(code: number, reason: string): void }>,
  clear: () => Promise<void>,
): Promise<void> {
  if (release) await bestEffort("demo.release", release());
  for (const ws of sockets) {
    try {
      ws.close(1000, "closed");
    } catch {
      // already closed
    }
  }
  await clear();
}

/** Keeps every audit and metric record of the effects, before any of them runs. */
function keepRecords(effects: readonly Effect[], ctx: EffectContext, deps: EffectDeps): void {
  const { meta, prev, next, now } = ctx;
  const pairing = next.pairing ?? prev.pairing;
  if (!pairing) return;
  const audit = (event: Pick<AuditEvent, "actor" | "type" | "detail">): void =>
    deps.audit.record({
      sessionId: pairing.sessionId,
      at: now,
      ...event,
      session: {
        screenRef: meta.screenRef,
        roomId: meta.roomId,
        mode: meta.mode,
        kind: pairing.kind,
        // The end drops the pairing's user, so the member is the one the session started with.
        userId: pairing.userId ?? prev.pairing?.userId ?? null,
      },
    });
  for (const fx of effects) {
    if (fx.fx === "audit") {
      audit({ actor: fx.actor, type: fx.type, detail: auditDetail(fx, ctx) });
      for (const [i, type] of filesBrought(fx, ctx).entries()) {
        // A millisecond apart: two alike at one moment would read as one record written twice (`again`).
        const at = now + i;
        const brought = { at, mode: meta.mode, kind: pairing.kind, roomId: null, cause: categoryOf(type) };
        deps.metrics.record({ ...brought, name: "file_brought" });
      }
    } else if (fx.fx === "metric" || fx.fx === "start") {
      // The count names nobody, so a live failure is also kept with its session: whoever writes in can be helped (REL-16).
      if (fx.fx === "start" && !fx.ok && fx.cause && meta.mode === "live")
        audit({ actor: "system", type: "start.failed", detail: { cause: fx.cause } });
      // A start is one row per approved session, so failed starts count against all of them; nothing in it names a person (REL-16).
      deps.metrics.record({
        at: now,
        mode: meta.mode,
        kind: pairing.kind,
        roomId: meta.roomId,
        name: fx.fx === "metric" ? fx.name : fx.ok ? "start_ok" : "start_failed",
        ...(fx.fx === "metric" && fx.ms !== undefined ? { ms: fx.ms } : {}),
        ...(fx.cause ? { cause: fx.cause } : {}),
      });
    }
  }
}

/**
 * Keeps the records, then runs the effects in order. `lost` says why the Directory did not take the new code: it maps
 * to another screen, or the call failed. Then nothing after the put has run, and the caller withdraws it.
 * `minted` is the link set this run's mint produced, returned per call: two calls interleaving across an await never
 * see each other's.
 * A revoke or a purge that throws is thrown again after the last effect, so an account end is retried (`accountEndRedo`).
 */
export async function runEffects(
  effects: Effect[],
  ctx: EffectContext,
  deps: EffectDeps,
): Promise<{ lost: LostCode; minted: LinkResponse | null }> {
  const { meta, prev, next, now } = ctx;
  const pairing = next.pairing ?? prev.pairing;
  let minted: LinkResponse | null = null;
  let failed: { error: unknown } | null = null;
  keepRecords(effects, ctx, deps);
  for (const fx of effects) {
    switch (fx.fx) {
      case "directory.put": {
        let lost: LostCode = "failed";
        await attempt(fx.fx, async () => {
          const put = await deps.directory.put(fx.code, meta.screenRef, fx.expiresAt, meta.mode === "demo");
          lost = put === "ok" ? null : put;
        });
        if (lost) return { lost, minted: null };
        // Each time a screen starts to wait for a phone: its first code, and the first after every session or Back. Not
        // the ones that take that code's place while it waits.
        if (!prev.codes.current && !prev.codes.previous)
          deps.metrics.record({ at: now, mode: meta.mode, kind: "", roomId: null, name: "code_shown" });
        break;
      }
      case "directory.remove":
        // The code expires by itself, so a Directory that cannot be reached loses nothing.
        await attempt(fx.fx, () => deps.directory.remove(fx.code));
        break;
      case "push":
        deps.push(fx.to);
        break;
      case "mint":
        // The machine has already committed, so a failed mint must not skip the approval's audit row, the member's
        // screen row or the alarm: the screen asks for the link again.
        try {
          minted = (await deps.seams.mint(fx.purpose, fx.item)) ?? minted;
        } catch {
          console.error("mint_failed");
        }
        break;
      case "revokeLinks":
        failed = (await attempt(fx.fx, () => deps.seams.revokeLinks())) ?? failed;
        break;
      case "purge":
        failed =
          (await attempt(fx.fx, () =>
            deps.seams.purge({ sessionId: pairing?.sessionId ?? null, file: fx.file, items: fx.items }),
          )) ?? failed;
        break;
      case "audit":
        if (pairing) {
          // Their `session` row must be there at the answer: a sign-out, a purge and a report find the room by it. The
          // screen has heard already.
          if (fx.type === "claimed" || fx.type === "approved") await deps.recorded();
          // Demo has no accounts; a live approval marks the account active this ISO week.
          if (fx.type === "approved" && pairing.userId && meta.mode === "live") {
            await bestEffort("active_week", deps.metrics.activeWeek(pairing.userId, now));
          }
          // An added file joins the row, by which its conversion is told to this screen and Trash names the screen. Taking
          // it out of the library ends no session: what is read plays on until End, and a new fetch is refused.
          const shows = fx.type === "approved" || fx.type === "item.added";
          if (shows && pairing.userId && pairing.phoneSession && meta.mode === "live") {
            await bestEffort(
              "screen.started",
              deps.seams.screenStarted(pairing.userId, screenRowOf(ctx, pairing.sessionId, pairing.phoneSession)),
            );
          }
          // The end drops the pairing's user, so the member is the one the session started with.
          const member = prev.pairing?.userId;
          if (fx.type === "ended" && member && meta.mode === "live") {
            await bestEffort("screen.ended", deps.seams.screenEnded(member, pairing.sessionId));
          }
        }
        break;
      case "metric":
      case "start":
        break; // kept above
      case "deleteAll":
        await deps.deleteAll();
        break;
    }
  }
  if (failed) throw failed.error;
  return { lost: null, minted };
}
