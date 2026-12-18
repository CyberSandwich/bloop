// The Members tab: who has an account, and suspend or unsuspend. Suspending signs them out of every screen; unsuspending
// gives the paused time back to their clocks (the server does both). The list comes a page at a time, Show More asking
// for the next by the server's cursor.
import { action, chip, table } from "../auth/cards.js";
import { failed } from "../auth/notify.js";
import { ADMIN as T } from "../core/copy-account.js";
import { COPY } from "../core/copy-auth.js";
import { ago } from "../core/format.js";
import { el } from "../core/ui.js";
import { sizeLabel } from "../shared/units.js";
import { change, fault, read } from "./kit.js";

/** @param {HTMLElement} host */
export async function mount(host) {
  const first = await read("/api/admin/members");
  if (!first.ok) return fault(host, first);
  /** @type {any[]} */
  const members = first.value.members;
  /** @type {string | null} */
  let next = first.value.next;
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
  const more = async () => {
    const page = await read(`/api/admin/members?after=${encodeURIComponent(next ?? "")}`);
    if (!page.ok) return failed(page, [T.moreFailed, COPY.tryLine]);
    const shown = members.length;
    members.push(...page.value.members);
    next = page.value.next;
    draw();
    // The pressed button is gone, so focus goes to the first new row rather than being dropped.
    host.querySelectorAll("tbody tr")[shown]?.querySelector("button")?.focus();
  };
  const draw = () =>
    host.replaceChildren(
      table(
        [T.colEmail, T.colState, T.colSeen, T.colStorage, T.colActions],
        members.map((m) => [
          [m.email],
          [
            m.suspendedAt !== null
              ? chip(T.suspended, "rose")
              : chip(m.status === "active" ? T.active : T.deleting, m.status === "active" ? "mint" : ""),
          ],
          [ago(Date.now(), m.lastSeenAt)],
          [sizeLabel(m.usedBytes)],
          [action(m.suspendedAt !== null ? T.unsuspend : T.suspend, "admin-member-suspend", flip(m))],
        ]),
      ),
      ...(next ? [action(T.showMore, "admin-members-more", more)] : []),
    );
  draw();
}
