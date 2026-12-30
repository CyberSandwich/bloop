// The Spend tab: the month's spend against its budget, and each priced meter, from the breaker's latest report.
import { card, note, redraw, row } from "../auth/cards.js";
import { ADMIN as T } from "../core/copy-admin.js";
import { PUBLIC as P } from "../core/copy-public.js";
import { el } from "../core/ui.js";
import { fault, read } from "./kit.js";

const usd = (/** @type {number} */ n) => `$${n.toFixed(2)}`;
const count = (/** @type {number} */ n) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });
const gb = (/** @type {number} */ bytes) => `${count(bytes / 1e9)} GB`;

/** @param {HTMLElement} host @returns {Promise<unknown>} */
export async function mount(host) {
  const res = await read("/api/admin/spend");
  if (!res.ok) return fault(host, res, () => mount(host), T.spend);
  const r = res.value.report;
  if (!r) return redraw(host, [card("p-spend", T.spend, [note(T.spendNone)])]);
  const storage = r.gauges[0];
  redraw(host, [
    card("p-spend", T.month, [
      row({ name: T.spent(usd(r.monthToDateUsd), usd(r.budgetUsd)), line: T.onTrack(usd(r.projectedUsd)) }),
      row({ name: T.storage, line: storage ? T.storedLine(gb(storage.value), gb(storage.stopAt)) : T.storageNone }),
      row({ name: T.sources, line: r.sources }),
      row({ name: T.unmeasured, line: r.unmeasured.join(", ") }),
    ]),
    // On a budget of their own, in no figure above.
    ...(r.visitors
      ? [
          card("p-visitors", P.visitors, [
            row({
              name: P.today(usd(r.visitors.todayUsd), usd(r.visitors.dayLineUsd)),
              line: P.brake[r.visitors.state],
            }),
            row({ name: P.thisMonth(usd(r.visitors.monthUsd), usd(r.visitors.monthLineUsd)) }),
          ]),
        ]
      : []),
    card(
      "p-meters",
      T.meters,
      r.meters.map((/** @type {any} */ m) =>
        row({
          name: m.label,
          line: T.meterLine(count(m.today), m.unit, count(m.monthToDate)),
          end: [el("span", { class: "row-end" }, [usd(m.monthToDateUsd)])],
        }),
      ),
    ),
  ]);
}
