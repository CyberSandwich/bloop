// One per user (idFromName(userId), eu): conversion progress, the hibernating socket to library pages, the user's live
// screens and the export lease (ADR 0015, 0016). It holds only ephemeral rows; the library itself is D1's.
// It never sets a timer and never leaves a promise un-awaited, so it hibernates between frames (LIB-11 hibernate).
// A socket's close needs no handler work: the runtime answers a Close itself.
import { DurableObject } from "cloudflare:workers";
import { HOUR_MS } from "../../../public/js/shared/units.js";
import { dbOf } from "../auth/db.ts";
import { readRun } from "../convert/results.ts";
import type { Env } from "../env.ts";
import { convertedOf } from "../library/present.ts";
import { purgeDueFiles } from "../library/purge.ts";
import { purgeDepsFor } from "../library/wiring.ts";
import { screenStub } from "../stubs.ts";
import {
  allProgress,
  clearProgress,
  closeSessionSockets,
  dropScreens,
  EXPORT_LEASE,
  EXPORT_LEASE_MS,
  endScreenRow,
  endScreenRows,
  idemGet,
  idemPut,
  leaseHeld,
  liveScreens,
  type Progress,
  prune,
  putScreen,
  recordProgress,
  releaseLease,
  renewLease,
  rowsLeft,
  type ScreenFilter,
  type ScreenRow,
  screensMatching,
  takeLease,
} from "./user-library-rules.ts";
import { initUserLibraryStorage } from "./user-library-schema.ts";

const PING = '{"v":1,"t":"ping"}';
const PONG = '{"v":1,"t":"pong"}';
const MAX_SOCKETS = 6;
/** `readyState` of an open socket; the Workers runtime has no `WebSocket.OPEN`. */
const READY_OPEN = 1;
/** Closed by a newer socket, or at its age limit: the client reconnects and the route checks the cookie again. */
const CLOSE_REPLACED = 4000;
const CLOSE_SESSION_ENDED = 4001;
const SOCKET_MAX_AGE_MS = 12 * HOUR_MS;
const SWEEP_MS = HOUR_MS;
/** While due files remain, the next purge round runs this soon. */
const PURGE_ROUND_MS = 30_000;
const PURGE_ROUNDS_PER_ALARM = 5;
const USER_KEY = "uid";

interface Attachment {
  /** The phone session's public id the socket was opened for. */
  s: string;
  at: number;
}

export class UserLibrary extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const repaired = initUserLibraryStorage(ctx.storage.sql, ctx.storage.kv);
    if (repaired.length > 0)
      console.warn(
        JSON.stringify({
          evt: "user_library_schema_repaired",
          tables: repaired,
        }),
      );
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  /** The route checked the cookie and Origin and names the session in `X-Session-Public`; nothing else reaches here. */
  override async fetch(request: Request): Promise<Response> {
    const session = request.headers.get("X-Session-Public");
    if (request.headers.get("Upgrade") !== "websocket" || !session) return new Response(null, { status: 426 });
    const open = this.openSockets();
    if (open.length >= MAX_SOCKETS) this.oldest(open)?.close(CLOSE_REPLACED, "replaced");
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server, [`s:${session}`]);
    server.serializeAttachment({
      s: session,
      at: Date.now(),
    } satisfies Attachment);
    server.send(
      JSON.stringify({
        t: "hello",
        progress: allProgress(this.ctx.storage.sql),
      }),
    );
    await this.arm();
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Frames from a client are ignored: the only message that matters is the ping the runtime answers itself. */
  override async webSocketMessage(): Promise<void> {}

  // ---- Conversion (V) ------------------------------------------------------------------------

  async progress(id: string, version: number, stage: string, done: number, total: number): Promise<void> {
    const p: Progress = { id, version, stage, done, total };
    if (recordProgress(this.ctx.storage.sql, p, Date.now())) this.broadcast({ t: "progress", id, stage, done, total });
    await this.arm();
  }

  /** What the list answers for a file still preparing, for a page that polls because its socket is blocked. */
  async currentProgress(): Promise<Progress[]> {
    return allProgress(this.ctx.storage.sql);
  }

  /** Page 1 is stored: the page refetches the row, so its tile can show slide 1 before the rest. */
  async pageReady(id: string): Promise<void> {
    this.broadcast({ t: "first", id });
  }

  async derivedReady(id: string, version: number): Promise<void> {
    clearProgress(this.ctx.storage.sql, id, version);
    this.broadcast({ t: "ready", id });
    await this.tellScreens(id, version);
  }

  /**
   * A session approved before its file finished converting learns the flags now (flow: Present from the library). The
   * Screen ignores a ref it does not hold or a session that ended, so a late or repeated call changes nothing; a
   * screen that cannot be reached asks again when its viewer reloads, so a failure is only logged.
   */
  private async tellScreens(id: string, version: number): Promise<void> {
    const rows = liveScreens(this.ctx.storage.sql).filter((r) => r.fileIds.includes(id));
    if (rows.length === 0) return;
    const row = await readRun(dbOf(this.env.DB), id, version, "library");
    const done = row ? convertedOf(row) : null;
    if (!done) return;
    const ref = `${id}:${version}`;
    for (const r of rows) {
      await screenStub(this.env, r.screenRef)
        .derivedReady(ref, done.derived, done.extra)
        .catch(() => console.error(JSON.stringify({ evt: "derived_ready_failed" })));
    }
  }

  async derivedFailed(id: string, version: number, code: string): Promise<void> {
    clearProgress(this.ctx.storage.sql, id, version);
    this.broadcast({ t: "failed", id, code });
  }

  /** The list or the quota changed server-side (a purge freed bytes): every open page refetches. */
  async quota(): Promise<void> {
    this.broadcast({ t: "quota" });
  }

  /** A library write landed on another request: every open page refetches. The frame carries nothing of the write (LIB-16). */
  async changed(): Promise<void> {
    this.broadcast({ t: "changed" });
  }

  // ---- Live screens (P1) ---------------------------------------------------------------------

  async screenStarted(row: ScreenRow): Promise<void> {
    putScreen(this.ctx.storage.sql, row);
  }

  async screenEnded(sessionId: string): Promise<void> {
    endScreenRow(this.ctx.storage.sql, sessionId, Date.now());
  }

  async listScreens(): Promise<ScreenRow[]> {
    return liveScreens(this.ctx.storage.sql);
  }

  /**
   * Ends the user's live screens, all of them or those of one phone session or showing one file. Each Screen ends its own
   * session, and only if the pairing's user is `userId`; a row is marked ended only once its Screen confirmed, so a
   * Screen that could not be reached stays listed. Returns how many were ended.
   */
  async endScreens(userId: string, filter: ScreenFilter = {}): Promise<number> {
    const rows = screensMatching(liveScreens(this.ctx.storage.sql), filter);
    return endScreenRows(
      this.ctx.storage.sql,
      rows,
      async (row) => {
        const ended = await screenStub(this.env, row.screenRef).endFromOwner(userId, row.sessionId);
        if (!ended.ok) console.error(JSON.stringify({ evt: "end_screen_failed", error: ended.error }));
        return ended.ok;
      },
      Date.now(),
    );
  }

  async forgetScreens(sessionIds: string[]): Promise<void> {
    dropScreens(this.ctx.storage.sql, sessionIds);
  }

  // ---- Sessions and erasure ------------------------------------------------------------------

  /** A session ended: its sockets go at once. */
  async closeSession(publicId: string): Promise<void> {
    await this.closeSessions([publicId]);
  }

  /** Several sessions ended at once (sign out everywhere, a deleted account): idempotent. */
  async closeSessions(publicIds: string[]): Promise<void> {
    closeSessionSockets(this.ctx, publicIds, CLOSE_SESSION_ENDED);
  }

  /** Account purge: every socket closes, then the storage and its alarm go. */
  async purge(): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) ws.close(CLOSE_SESSION_ENDED, "account erased");
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    // The instance keeps running after this call: a stream that is still ending calls exportEnd, which needs its tables.
    initUserLibraryStorage(this.ctx.storage.sql, this.ctx.storage.kv);
  }

  // ---- Idempotency (the adapter behind idem.ts) ----------------------------------------------

  async idemGet(key: string) {
    return idemGet(this.ctx.storage.sql, key, Date.now());
  }

  async idemPut(key: string, bodyHash: string, answer: string): Promise<void> {
    idemPut(this.ctx.storage.sql, key, bodyHash, answer, Date.now());
    await this.arm();
  }

  // ---- Export lease and purge ----------------------------------------------------------------

  /** One export at a time: true when `holder` took the lease (15 minutes, renewed while the client reads). */
  async exportBegin(holder: string): Promise<boolean> {
    const taken = takeLease(this.ctx.storage.sql, EXPORT_LEASE, holder, Date.now(), EXPORT_LEASE_MS);
    await this.arm();
    return taken;
  }

  /** The download is still moving bytes: the lease runs on. False when it already lapsed. */
  async exportBeat(holder: string): Promise<boolean> {
    return renewLease(this.ctx.storage.sql, EXPORT_LEASE, holder, Date.now(), EXPORT_LEASE_MS);
  }

  async exportEnd(holder: string): Promise<void> {
    releaseLease(this.ctx.storage.sql, EXPORT_LEASE, holder);
  }

  async exportActive(): Promise<boolean> {
    return leaseHeld(this.ctx.storage.sql, EXPORT_LEASE, Date.now());
  }

  /** Delete Now or Empty Trash made files due: purge them now, and keep going in rounds while more are due. */
  async kickPurge(userId: string): Promise<void> {
    this.ctx.storage.kv.put(USER_KEY, userId);
    await this.ctx.storage.setAlarm(Date.now());
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as Attachment | null;
      if (!att || now - att.at >= SOCKET_MAX_AGE_MS) ws.close(CLOSE_REPLACED, "refresh");
    }
    prune(this.ctx.storage.sql, now);
    const { more, pass2 } = await this.purgeRound();
    await this.ctx.storage.deleteAlarm();
    await this.arm(more ? [Date.now() + PURGE_ROUND_MS] : pass2 === null ? [] : [pass2]);
  }

  /** The user's due files, a few R2 rounds at a time: whether more are due now, and when the next second pass is. */
  private async purgeRound(): Promise<{ more: boolean; pass2: number | null }> {
    const userId = this.ctx.storage.kv.get<string>(USER_KEY);
    if (!userId) return { more: false, pass2: null };
    const sql = this.ctx.storage.sql;
    const deps = {
      ...purgeDepsFor(this.env),
      exporting: async () => leaseHeld(sql, EXPORT_LEASE, Date.now()),
    };
    const report = await purgeDueFiles(this.env, { userId, budget: { rounds: PURGE_ROUNDS_PER_ALARM } }, deps);
    if (report.freed.length > 0) this.broadcast({ t: "quota" });
    return { more: report.more, pass2: report.nextPass2 };
  }

  /** One alarm at the next need, or none: a socket's age limit, the next sweep while ephemeral rows are left, `extra`. */
  private async arm(extra: number[] = []): Promise<void> {
    const now = Date.now();
    const times = this.openSockets().flatMap((ws) => {
      const att = ws.deserializeAttachment() as Attachment | null;
      return att ? [att.at + SOCKET_MAX_AGE_MS] : [];
    });
    times.push(...extra);
    if (rowsLeft(this.ctx.storage.sql)) times.push(now + SWEEP_MS);
    const current = await this.ctx.storage.getAlarm();
    if (times.length === 0) {
      if (current !== null) await this.ctx.storage.deleteAlarm();
      return;
    }
    const next = Math.max(Math.min(...times), now + 1000);
    if (current === null || current > next) await this.ctx.storage.setAlarm(next);
  }

  /** A closed socket can stay listed until the runtime lets go of it: only open ones count toward the cap and the alarm. */
  private openSockets(): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === READY_OPEN);
  }

  private oldest(sockets: WebSocket[]): WebSocket | undefined {
    const at = (ws: WebSocket) => (ws.deserializeAttachment() as Attachment | null)?.at ?? 0;
    return sockets.reduce<WebSocket | undefined>((a, b) => (a && at(a) <= at(b) ? a : b), undefined);
  }

  private broadcast(frame: Record<string, unknown>): void {
    const text = JSON.stringify(frame);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(text);
      } catch {
        // A socket that cannot take a frame is already closing; the client reconnects and gets the hello.
      }
    }
  }
}
