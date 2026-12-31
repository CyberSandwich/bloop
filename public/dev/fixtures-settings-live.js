// Settings and Admin with a server behind them, as far as a person presses: every change answers and is there when the page is
// drawn again. For the walk; the other states of both pages hold one moment each. A reload begins anew.
import { MEMBERS, PASSKEYS, REPORTS, SESSIONS, STATUS } from "./fixtures-account.js";
import { INVITES } from "./fixtures-auth.js";
import { OPENS, PAGE } from "./fixtures-page.js";
import { PUBLIC_STATES } from "./fixtures-public.js";
import { ok, refuse } from "./stubs.js";

const DAY = 24 * 60 * 60_000;
const CODE = { challengeId: "c".repeat(22), ttlSeconds: 600 };

/** One route for each of these rows. @param {{id: string}[]} rows @param {(id: string) => Record<string, unknown>} routes */
const each = (rows, routes) => Object.assign({}, ...rows.map((r) => routes(r.id)));

/** @param {Record<string, any>} me @returns {Record<string, any>} */
export function settingsLive(me) {
  let [who, page, sessions, passkeys] = [{ ...me }, { ...PAGE }, [...SESSIONS], [...PASSKEYS]];
  let asked = "";
  // Every day counted: an ordinary member's line has no gap (OPENS keeps one for the other states).
  const opens = { ...OPENS, page: OPENS.page.map((n, i) => n ?? OPENS.page[i - 22] ?? 0) };
  return {
    "GET /api/me": () => ok({ ...who, passkeys: passkeys.length }),
    "GET /api/me/sessions": () => ok(sessions),
    "GET /api/me/passkeys": () => ok(passkeys),
    "GET /api/page": () => ok(page),
    "GET /api/page/opens": () => ok(opens),
    "PATCH /api/page": (/** @type {object} */ patch) => {
      page = { ...page, ...patch };
      return ok(page);
    },
    ...each(SESSIONS, (id) => ({
      [`DELETE /api/me/sessions/${id}`]: () => {
        sessions = sessions.filter((s) => s.id !== id);
        return ok({});
      },
    })),
    ...each(PASSKEYS, (id) => ({
      [`PATCH /api/me/passkeys/${id}`]: (/** @type {{name?: string}} */ { name = "Passkey" }) => {
        passkeys = passkeys.map((p) => (p.id === id ? { ...p, name } : p));
        return ok({ id, name });
      },
      [`DELETE /api/me/passkeys/${id}`]: () => {
        passkeys = passkeys.filter((p) => p.id !== id);
        return ok({});
      },
    })),
    "POST /api/me/signout": () => ok({ signedIn: false }),
    "POST /api/me/signout-all": () => ok({ signedIn: false }),
    "POST /api/me/email/request": (/** @type {{email?: string}} */ { email = "" }) => {
      asked = email;
      return ok(CODE);
    },
    "POST /api/me/email/verify": () => {
      who = { ...who, email: asked };
      return ok({ email: asked });
    },
    "POST /api/me/reauth/code/request": () => ok(CODE),
    "POST /api/me/reauth/code/verify": () => ok({ reauthed: true }),
    "GET /api/me/audit": () => ok({ rows: [], nextId: null }),
    "DELETE /api/me": () => {
      who = { ...who, status: "deleting", deleteAfter: Date.now() + 30 * DAY };
      return ok({ signedIn: true, deleting: true });
    },
    "POST /api/me/restore": () => {
      who = { ...who, status: "active", deleteAfter: null };
      return ok({ signedIn: true, deleting: false });
    },
  };
}

/** @returns {Record<string, any>} */
function invitesLive() {
  let invites = [...INVITES];
  const answer = (/** @type {string} */ id) => {
    const expiresAt = Date.now() + 7 * DAY;
    invites = invites.map((i) => (i.id === id ? { ...i, status: "open", expiresAt } : i));
    return ok({ id, link: "https://bloop.here/invite#sample", expiresAt, mailed: true });
  };
  return {
    "GET /api/admin/invites": () =>
      ok({ invites, usage: { open: invites.length, members: 3, cap: 25 }, you: "admin@example.test" }),
    "POST /api/admin/invites": (/** @type {{email: string}} */ { email }) => {
      const [like] = INVITES;
      if (invites.some((i) => i.email === email)) return refuse("already_member", 409);
      if (like) invites = [{ ...like, id: "i9", email }, ...invites.filter((i) => i.id !== "i9")];
      return answer("i9");
    },
    ...each([...INVITES, { id: "i9" }], (id) => ({
      [`POST /api/admin/invites/${id}/resend`]: () => answer(id),
      [`DELETE /api/admin/invites/${id}`]: () => {
        invites = invites.map((i) => (i.id === id ? { ...i, status: "revoked" } : i));
        return ok({});
      },
    })),
  };
}

/** @returns {Record<string, any>} */
function peopleLive() {
  /** @type {Record<string, any>[]} */
  let members = [...MEMBERS];
  /** @type {Record<string, any>[]} */
  let reports = [...REPORTS];
  /** @typedef {(body: any) => object} Of what the row becomes, and what the server answers */
  const member =
    (/** @type {string} */ id, /** @type {Of} */ to, /** @type {Of} */ said) => (/** @type {any} */ body) => {
      members = members.map((m) => (m.id === id ? { ...m, ...to(body) } : m));
      return ok(said(body));
    };
  const report =
    (/** @type {string} */ id, /** @type {Of} */ to, /** @type {Of} */ said) => (/** @type {any} */ body) => {
      reports = reports.map((r) => (r.id === id ? { ...r, ...to(body) } : r));
      return ok(said(body));
    };
  const until = Date.now() + 14 * DAY;
  const hold = () => ({ heldUntil: until });
  const held = () => ({ held: 3, missing: 0, more: false, heldUntil: until });
  const free = () => ({ heldUntil: null });
  const told = { mailed: true, withheld: false };
  return {
    "GET /api/admin/members": () => ok({ members, next: null }),
    "POST /api/admin/blocks": (/** @type {{blocked?: boolean}} */ { blocked = true }) =>
      ok({ blocked, alreadyBlocked: !blocked }),
    ...each(MEMBERS, (id) => ({
      [`POST /api/admin/members/${id}/suspend`]: member(
        id,
        ({ reason = "" }) => ({ suspendedAt: Date.now(), suspendedReason: reason }),
        () => ({ id, suspended: true, ...told }),
      ),
      [`POST /api/admin/members/${id}/unsuspend`]: member(
        id,
        () => ({ suspendedAt: null, suspendedReason: null }),
        () => ({ id, suspended: false }),
      ),
      [`POST /api/admin/members/${id}/email`]: member(
        id,
        ({ email = "" }) => ({ email }),
        ({ email = "" }) => ({ id, email, mailed: true }),
      ),
      [`POST /api/admin/members/${id}/quota`]: member(
        id,
        ({ quotaBytes = 0 }) => ({ quotaBytes }),
        ({ quotaBytes = 0 }) => ({ id, quotaBytes }),
      ),
      [`POST /api/admin/members/${id}/close`]: member(
        id,
        () => ({ status: "deleting" }),
        () => ({ id, deleteAfter: Date.now() + 30 * DAY, ...told }),
      ),
      [`POST /api/admin/members/${id}/hold`]: member(id, hold, held),
      [`POST /api/admin/members/${id}/release`]: member(id, free, free),
    })),
    "GET /api/admin/reports": () => ok({ reports, next: null, ordinaryCopiesFull: false }),
    "POST /api/admin/reports": (/** @type {object} */ body) => {
      reports = [{ ...REPORTS[1], id: "r9", createdAt: Date.now(), channel: "email", ...body }, ...reports];
      return { ...ok({ id: "r9" }), status: 201 };
    },
    ...each([...REPORTS, { id: "r9" }], (id) => ({
      [`POST /api/admin/reports/${id}/resolve`]: report(
        id,
        ({ action }) => ({
          status: "resolved",
          resolution: action === "disable" ? "disabled" : "dismissed",
          fileDisabled: action === "disable",
        }),
        ({ action }) => ({ id, resolution: action === "disable" ? "disabled" : "dismissed", ...told }),
      ),
      [`POST /api/admin/reports/${id}/enable`]: report(
        id,
        () => ({ fileDisabled: false }),
        () => ({ id, enabled: true }),
      ),
      [`POST /api/admin/reports/${id}/nca`]: report(
        id,
        () => ({ ncaFiled: true }),
        () => ({ id, filed: true }),
      ),
      [`POST /api/admin/reports/${id}/hold`]: report(id, hold, held),
      [`POST /api/admin/reports/${id}/release`]: report(id, free, free),
    })),
  };
}

/** @returns {Record<string, any>} */
function statusLive() {
  /** @type {Record<string, any>} */
  let s = {
    ...STATUS,
    mode: "open",
    trips: [],
    switches: STATUS.switches.map((sw) => ({ ...sw, value: sw.values[0] })),
  };
  const turn = (/** @type {string} */ name, /** @type {string} */ value) => {
    s = { ...s, switches: s.switches.map((/** @type {any} */ sw) => (sw.name === name ? { ...sw, value } : sw)) };
  };
  turn("public", "off");
  const put = (/** @type {string} */ key, /** @type {(value: string) => void} */ run) => ({
    [`PUT /api/admin/settings/${key}`]: (/** @type {{value?: string}} */ { value = "off" }) => {
      run(value);
      return ok({ key, value });
    },
  });
  return {
    "GET /api/admin/status": () => ok(s),
    ...Object.assign({}, ...STATUS.switches.map((sw) => put(sw.name, (value) => turn(sw.name, value)))),
    ...put("launch_mode", (mode) => {
      s = { ...s, mode };
    }),
    ...put("preview_lockout", (value) => {
      s = { ...s, lockout: value === "1" };
    }),
    ...Object.assign(
      {},
      ...Object.keys(STATUS.gates).map((key) =>
        put(key, (value) => {
          s = { ...s, gates: { ...s.gates, [key]: value === "1" } };
        }),
      ),
    ),
    "POST /api/admin/view": (/** @type {{open?: boolean}} */ { open = false }) => ok({ viewing: open }),
    "POST /api/admin/stop": () => {
      const stopped = ["guest_files", "uploads", "convert", "export"];
      for (const name of stopped) turn(name, name === "guest_files" ? "stopped" : "off");
      return ok({ stopped });
    },
  };
}

const shown = (/** @type {string} */ id) => PUBLIC_STATES.find((s) => s.id === id)?.api ?? {};

/** Every tab of Admin on an ordinary day. @param {Record<string, any>} spend its answer */
export const adminLive = (spend) => ({
  ...shown("admin-public"),
  ...spend,
  ...invitesLive(),
  ...peopleLive(),
  ...statusLive(),
});
