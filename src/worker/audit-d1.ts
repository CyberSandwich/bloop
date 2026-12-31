// AuditLog over D1: one `audit_event` row per event, and a `session` row the events update. File contents,
// tokens, codes and IPs have no column; `detail` keeps only the allowed keys (sanitizeDetail).

import { DAY_MS } from "../../public/js/shared/units.js";
import {
  type AuditEvent,
  type AuditLog,
  type AuditQuery,
  type AuditRow,
  ERASED_SCOPE,
  sanitizeDetail,
  userScope,
} from "./audit.ts";
import type { BatchDb, Statement } from "./auth/db.ts";
import { auditCsvHeader, auditCsvLine, auditRecord } from "./export-format.ts";

const PAGE = 500;

/** A file name goes in only while its member's account stands: a write that comes after the erasure must not bring one back. */
const named = (user: string): string =>
  `(${user} IS NULL OR EXISTS (SELECT 1 FROM app_user WHERE id = ${user} AND status <> 'purging'))`;

interface RawRow {
  id: number;
  session_id: string;
  at: number;
  actor: AuditRow["actor"];
  type: AuditRow["type"];
  detail: string;
  mode: AuditRow["mode"];
  kind: AuditRow["kind"];
  room_ref: string | null;
  user_email: string | null;
}

const SELECT = `SELECT a.id, a.session_id, a.at, a.actor, a.type, a.detail, s.mode, s.kind,
    r.screen_ref AS room_ref, u.email AS user_email
  FROM audit_event a
  LEFT JOIN session s ON s.id = a.session_id
  LEFT JOIN room r ON r.id = s.room_id
  LEFT JOIN app_user u ON u.id = s.user_id`;

function toRow(raw: RawRow): AuditRow {
  return {
    id: raw.id,
    sessionId: raw.session_id,
    at: raw.at,
    actor: raw.actor,
    type: raw.type,
    detail: JSON.parse(raw.detail) as AuditRow["detail"],
    mode: raw.mode,
    kind: raw.kind,
    roomRef: raw.room_ref,
    userEmail: raw.user_email,
  };
}

export class D1AuditLog implements AuditLog {
  constructor(private readonly db: BatchDb) {}

  /** One batch, so a write that failed left nothing and is safe to try again. */
  async record(e: AuditEvent, again = false): Promise<void> {
    const detail = sanitizeDetail(e.detail);
    const { session: ctx } = e;
    // A demo session keeps no account. The user must exist, or the foreign key would drop the whole event.
    const user = !ctx || ctx.mode === "demo" ? null : ctx.userId;
    const statements: Statement[] = [];
    if (ctx) {
      statements.push(
        this.db
          .prepare(
            `INSERT OR IGNORE INTO session (id, screen_ref, room_id, mode, kind, user_id, claimed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, (SELECT id FROM app_user WHERE id = ?6), ?7)`,
          )
          .bind(e.sessionId, ctx.screenRef, ctx.roomId, ctx.mode, ctx.kind, user, e.at),
      );
      if (e.type === "approved" && user) {
        statements.push(
          this.db
            .prepare("UPDATE session SET user_id = (SELECT id FROM app_user WHERE id = ?1) WHERE id = ?2")
            .bind(user, e.sessionId),
        );
      }
    }
    statements.push(
      this.db
        .prepare(
          `INSERT INTO audit_event (session_id, at, actor, type, detail)
           SELECT ?1, ?2, ?3, ?4, CASE WHEN ${named("?6")} THEN ?5 ELSE json_remove(?5, '$.fileName') END
           WHERE ?7 = 0 OR NOT EXISTS (SELECT 1 FROM audit_event WHERE session_id = ?1 AND at = ?2 AND actor = ?3
             AND type = ?4 AND json_remove(detail, '$.fileName') = json_remove(?5, '$.fileName'))`,
        )
        .bind(e.sessionId, e.at, e.actor, e.type, JSON.stringify(detail), user, Number(again)),
      ...this.sessionUpdate(e, detail, user),
    );
    await this.db.batch(statements);
  }

  /** Mirrors the event into the session row the export and the retention rules read. */
  private sessionUpdate(e: AuditEvent, detail: AuditEvent["detail"], user: string | null): Statement[] {
    const set = (sql: string, ...values: unknown[]) => [
      this.db.prepare(`UPDATE session SET ${sql} WHERE id = ?1`).bind(e.sessionId, ...values),
    ];
    switch (e.type) {
      case "approved": {
        const { fileName, source } = detail;
        return set(
          `approved_at = ?2, file_name = CASE WHEN ${named("?5")} THEN ?3 END, source = ?4`,
          ...[e.at, fileName ?? null, source ?? null, user],
        );
      }
      case "item.added":
        return set(
          `file_name = CASE WHEN ${named("?4")} THEN ?2 END, source = ?3`,
          ...[detail.fileName ?? null, detail.source ?? null, user],
        );
      case "link.fetched":
        // The phone's own download opens nothing on the screen.
        if (e.actor === "phone") return [];
        return set("first_open_at = COALESCE(first_open_at, ?2), open_mode = ?3", e.at, detail.purpose ?? null);
      case "ended":
      case "canceled":
        return set("ended_at = ?2, end_reason = ?3", e.at, detail.reason ?? null);
      default:
        return [];
    }
  }

  /** Starts from the person's sessions. The `+` keeps SQLite from walking everyone's events by id instead. */
  async forUser(userId: string, limit: number, beforeId?: number): Promise<AuditRow[]> {
    const { results } = await this.db
      .prepare(
        `${SELECT} WHERE a.id IN (SELECT id FROM audit_event
           WHERE session_id IN (SELECT id FROM session WHERE user_id = ?1 UNION ALL SELECT ?4) AND +id < ?2
           ORDER BY +id DESC LIMIT ?3) ORDER BY a.id DESC`,
      )
      .bind(userId, beforeId ?? Number.MAX_SAFE_INTEGER, limit, userScope(userId))
      .all<RawRow>();
    return results.map(toRow);
  }

  async export(q: AuditQuery): Promise<ReadableStream<Uint8Array>> {
    const encoder = new TextEncoder();
    const csv = q.format === "csv";
    let lastId = 0;
    let started = false;
    let written = false;
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        const { results } = await this.db
          .prepare(
            `${SELECT} WHERE a.id > ?1 AND a.at >= ?2 AND a.at < ?3 AND (?4 IS NULL OR r.org_id = ?4)
             ORDER BY a.id LIMIT ?5`,
          )
          .bind(lastId, q.from, q.to, q.orgId, PAGE)
          .all<RawRow>();
        const rows = results.map(toRow);
        let text = started ? "" : csv ? auditCsvHeader() : "[";
        started = true;
        for (const row of rows) {
          text += csv ? auditCsvLine(row) : `${written ? "," : ""}${JSON.stringify(auditRecord(row))}`;
          written = true;
        }
        const last = rows.at(-1);
        if (last) lastId = last.id;
        const done = rows.length < PAGE;
        if (done && !csv) text += "]";
        controller.enqueue(encoder.encode(text));
        if (done) controller.close();
      },
    });
  }

  async purge(now: number, retention: { liveDays: number; demoDays: number }): Promise<number> {
    const live = now - retention.liveDays * DAY_MS;
    const demo = now - retention.demoDays * DAY_MS;
    const events = await this.db
      .prepare(
        `DELETE FROM audit_event WHERE at < ?1
           OR (at < ?2 AND session_id IN (SELECT id FROM session WHERE mode = 'demo'))`,
      )
      .bind(live, demo)
      .run();
    const sessions = await this.db
      .prepare("DELETE FROM session WHERE (mode = 'live' AND claimed_at < ?1) OR (mode = 'demo' AND claimed_at < ?2)")
      .bind(live, demo)
      .run();
    return events.meta.changes + sessions.meta.changes;
  }

  async anonymizeUser(userId: string): Promise<number> {
    // Detail first: once user_id is cleared the sessions can no longer be found.
    await this.db
      .prepare(
        `UPDATE audit_event SET detail = json_remove(detail, '$.fileName')
         WHERE session_id IN (SELECT id FROM session WHERE user_id = ?)`,
      )
      .bind(userId)
      .run();
    await this.db
      .prepare("UPDATE audit_event SET session_id = ? WHERE session_id = ?")
      .bind(ERASED_SCOPE, userScope(userId))
      .run();
    const sessions = await this.db
      .prepare("UPDATE session SET user_id = NULL, file_name = NULL WHERE user_id = ?")
      .bind(userId)
      .run();
    return sessions.meta.changes;
  }
}
