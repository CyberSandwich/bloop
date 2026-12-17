// Applies the machine's effects, in order, for the Screen object. No Cloudflare types, so unit tests
// drive it with fakes. Each effect maps to one seam; the stubs are replaced by their modules.
import type { LinkPurpose, LinkResponse } from "../../shared/protocol.ts";
import type { AuditEvent, AuditLog } from "../audit.ts";
import type { Effect, FileRef, Machine, StartCause } from "../machine.ts";
import type { Metrics } from "../metrics.ts";
import { idemPurge } from "../seams/pairing/idem.ts";
import type { CodeDirectory } from "../seams/pairing.ts";
import type { Meta } from "../views.ts";
import type { Kv } from "./ledger.ts";
import { CORRUPT_END_KEY, type CorruptEnd } from "./schema.ts";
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
  /** One start data point (REL-16): the mode, ok and a cause, nothing that names a person. R's writer fills it (R9). */
  start(input: { mode: Meta["mode"]; ok: boolean; cause: StartCause | null }): Promise<void>;
}

export const noopSeams: SessionSeams = {
  async screenStarted() {},
  async screenEnded() {},
  async mint() {
    return null;
  },
  async revokeLinks() {},
  async purge() {},
  // transitional: removed in R9 (R's Analytics Engine writer)
  async start() {},
};

export interface EffectDeps {
  directory: Pick<CodeDirectory, "put" | "remove">;
  audit: Pick<AuditLog, "record">;
  metrics: Pick<Metrics, "record" | "activeWeek">;
  seams: SessionSeams;
  push(to: "screen" | "phone" | "both"): void;
  /** Close sockets and delete all storage. */
  deleteAll(): Promise<void>;
}

export interface EffectContext {
  meta: Meta;
  prev: Machine;
  next: Machine;
  now: number;
}

function auditDetail(fx: Extract<Effect, { fx: "audit" }>, { prev, next }: EffectContext): AuditEvent["detail"] {
  const session = next.session ?? prev.session;
  const withFile = fx.type === "approved" || fx.type === "ended";
  const withReason = fx.type === "canceled" || fx.type === "ended";
  // One row per session: the item names in one field, and the source of its files (a session has one source).
  const names = session?.items.map((i) => (i.kind === "file" ? i.name : i.title)).join(", ");
  const file = session?.items.find((i) => i.kind === "file");
  return {
    ...(withFile && names ? { fileName: names } : {}),
    ...(withFile && file?.kind === "file" ? { source: file.source } : {}),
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
    label: meta.roomName ?? "a screen",
    fileIds: items.flatMap((i) => (i.kind === "file" && i.source === "library" ? [i.ref.split(":")[0] ?? ""] : [])),
    startedAt: next.session?.approvedAt ?? 0,
    endsAt: next.session?.endsAt ?? null,
  };
}

/** A failing audit or metrics write must not stop the session from ending or the screen from updating. */
export async function bestEffort(write: Promise<void>): Promise<void> {
  try {
    await write;
  } catch {
    console.error("record_failed");
  }
}

/** Runs each effect on its own, in order: one that throws never skips those after it. */
async function runEach(effects: readonly Effect[], run: (fx: Effect) => Promise<unknown>): Promise<void> {
  for (const fx of effects) {
    try {
      await run(fx);
    } catch {
      console.error("effect_failed");
    }
  }
}

/**
 * The end step 8 made (schema.ts corruptEndOf): each effect on its own, so one that throws never skips the audit row
 * or the push, then the idempotency rows and a demo's slot. The marker goes only after every one was tried; an alarm
 * that dies midway is retried and runs them again.
 */
export async function finishCorruptEnd(
  kv: Kv & { delete(key: string): unknown },
  { m, meta, now }: { m: Machine | null; meta: Meta | null; now: number },
  deps: EffectDeps,
  releaseDemo: () => Promise<void>,
): Promise<void> {
  const pending = kv.get<CorruptEnd | null>(CORRUPT_END_KEY);
  if (pending === undefined) return;
  if (pending && m && meta) {
    const ctx = { meta, prev: m, next: m, now };
    // The guest object is named by the session the corrupt machine held, apart from the repaired pairing.
    await runEach(Array.isArray(pending.effects) ? pending.effects : [], (fx) =>
      fx.fx === "purge"
        ? deps.seams.purge({ sessionId: pending.sessionId, file: fx.file })
        : runEffects([fx], ctx, deps),
    );
    idemPurge(kv);
    if (meta.mode === "demo") await bestEffort(releaseDemo());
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
  if (release) await bestEffort(release());
  for (const ws of sockets) {
    try {
      ws.close(1000, "closed");
    } catch {
      // already closed
    }
  }
  await clear();
}

/**
 * Runs the effects in order. Returns `collided: true` when the Directory already maps the new code
 * to another screen: the caller draws again, and nothing after the put (the push) has run. `minted` is the link set
 * this run's mint produced, returned per call: two calls interleaving across an await never see each other's.
 */
export async function runEffects(
  effects: Effect[],
  ctx: EffectContext,
  deps: EffectDeps,
): Promise<{ collided: boolean; minted: LinkResponse | null }> {
  const { meta, prev, next, now } = ctx;
  const pairing = next.pairing ?? prev.pairing;
  let minted: LinkResponse | null = null;
  for (const fx of effects) {
    switch (fx.fx) {
      case "directory.put":
        if ((await deps.directory.put(fx.code, meta.screenRef, fx.expiresAt, meta.mode === "demo")) === "collision")
          return { collided: true, minted: null };
        break;
      case "directory.remove":
        await deps.directory.remove(fx.code);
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
        await deps.seams.revokeLinks();
        break;
      case "purge":
        await deps.seams.purge({ sessionId: pairing?.sessionId ?? null, file: fx.file, items: fx.items });
        break;
      case "audit":
        if (pairing) {
          await bestEffort(
            deps.audit.record({
              sessionId: pairing.sessionId,
              at: now,
              actor: fx.actor,
              type: fx.type,
              detail: auditDetail(fx, ctx),
              session: {
                screenRef: meta.screenRef,
                roomId: meta.roomId,
                mode: meta.mode,
                kind: pairing.kind,
                userId: pairing.userId,
              },
            }),
          );
          // Demo has no accounts; a live approval marks the account active this ISO week.
          if (fx.type === "approved" && pairing.userId && meta.mode === "live") {
            await bestEffort(deps.metrics.activeWeek(pairing.userId, now));
            if (pairing.phoneSession) {
              await bestEffort(
                deps.seams.screenStarted(pairing.userId, screenRowOf(ctx, pairing.sessionId, pairing.phoneSession)),
              );
            }
          }
          // The end drops the pairing's user, so the member is the one the session started with.
          const member = prev.pairing?.userId;
          if (fx.type === "ended" && member && meta.mode === "live") {
            await bestEffort(deps.seams.screenEnded(member, pairing.sessionId));
          }
        }
        break;
      case "metric":
        if (pairing) {
          await bestEffort(
            deps.metrics.record({
              at: now,
              mode: meta.mode,
              kind: pairing.kind,
              roomId: meta.roomId,
              name: fx.name,
              ...(fx.ms !== undefined ? { ms: fx.ms } : {}),
              ...(fx.cause ? { cause: fx.cause } : {}),
            }),
          );
        }
        break;
      case "start":
        await bestEffort(deps.seams.start({ mode: meta.mode, ok: fx.ok, cause: fx.cause }));
        break;
      case "deleteAll":
        await deps.deleteAll();
        break;
    }
  }
  return { collided: false, minted };
}
