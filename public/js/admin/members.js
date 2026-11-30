// The Members tab: who has an account, and suspend or unsuspend. Suspending signs them out of every screen; unsuspending
// gives the paused time back to their clocks (the server does both).
import { action, chip } from "../auth/cards.js";
import { ADMIN as T } from "../core/copy-account.js";
import { ago } from "../core/format.js";
import { el } from "../core/ui.js";
import { MIB } from "../shared/units.js";
import { change, fault, read, table } from "./kit.js";

/** @param {HTMLElement} host */
export async function mount(host) {
  const res = await read("/api/admin/members");
  if (!res.ok) return fault(host, res);
  const { members } = res.value;
  if (members.length === 0) return host.replaceChildren(el("p", { class: "body" }, [T.membersNone]));
  const flip = (/** @type {any} */ m) => async () => {
    const suspended = m.suspendedAt !== null;
    const ok = await change({
      title: suspended ? T.unsuspendAsk : T.suspendAsk,
      line: suspended ? T.unsuspendLine : T.suspendLine,
      action: suspended ? T.unsuspend : T.suspend,
      rose: !suspended,
      path: `/api/admin/members/${encodeURIComponent(m.id)}/${suspended ? "unsuspend" : "suspend"}`,
    });
    if (ok) await mount(host);
  };
  host.replaceChildren(
    table(
      [T.colEmail, T.colState, T.colSeen, T.colStorage, T.colActions],
      members.map((/** @type {any} */ m) => [
        [m.email],
        [
          m.suspendedAt !== null
            ? chip(T.suspended, "off")
            : chip(m.status === "active" ? T.active : T.deleting, m.status === "active" ? "on" : ""),
        ],
        [ago(Date.now(), m.lastSeenAt)],
        [`${(m.usedBytes / MIB).toFixed(1)} MB`],
        [action(m.suspendedAt !== null ? T.unsuspend : T.suspend, "admin-member-suspend", flip(m))],
      ]),
    ),
  );
}
