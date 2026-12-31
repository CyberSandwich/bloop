// A signed-in owner for a browser run, and files put into their library by the ordinary upload.
import { createHash, randomBytes, randomUUID } from "node:crypto";

export const COOKIE = "__Host-bloop_sid";
const token = (bytes = 16) => randomBytes(bytes).toString("base64url");

/** The owner's cookie, and what the database has to hold for it: them, their session, and the modules switched on. */
export function owner() {
  const [id, sid, now] = [token(), token(32), Date.now()];
  const email = "ada@example.test";
  const session = createHash("sha256").update(sid).digest("hex");
  const sql = [
    `INSERT INTO app_user (id, tid, oid, email, email_norm, created_at, last_seen_at) VALUES ('${id}', 'email', '${id}', '${email}', '${email}', ${now}, ${now})`,
    `INSERT INTO phone_session (id_hash, user_id, created_at, last_seen_at, expires_at, public_id, method, label, reauth_at) VALUES ('${session}', '${id}', ${now}, ${now}, ${now + 86_400_000}, '${token()}', 'code', 'Chrome', ${now})`,
    "INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('modules', 'on', 0)",
  ].join("; ");
  return { sid, sql };
}

/** A clock that counts down five minutes, as its editor saves it. */
export const CLOCK = JSON.stringify({
  bloop: 1,
  module: "clock",
  version: 1,
  setup: { face: "timer", time: [300] },
  saved: null,
});

/** Uploads one file of a single part; its id. @param {string} origin @param {string} sid @param {string} name @param {Uint8Array} bytes */
export async function put(origin, sid, name, bytes) {
  /** @param {string} method @param {string} path @param {any} body @param {string} type */
  const send = async (method, path, body, type = "application/json") => {
    const res = await fetch(origin + path, {
      method,
      headers: { Cookie: `${COOKIE}=${sid}`, Origin: origin, "Content-Type": type, "Idempotency-Key": randomUUID() },
      body,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`);
    return JSON.parse(text);
  };
  const fingerprint = createHash("sha256").update(bytes).digest("hex");
  const made = await send("POST", "/api/uploads", JSON.stringify({ name, bytes: bytes.length, fingerprint }));
  if (made.parts !== 1) throw new Error(`${name} takes ${made.parts} parts`);
  await send("PUT", `/api/uploads/${made.uploadId}/parts/1`, bytes, "application/octet-stream");
  const done = await send("POST", `/api/uploads/${made.uploadId}/complete`, "{}");
  if (done.state !== "ready") throw new Error(`${name} is ${done.state}`);
  return String(done.file.id);
}
