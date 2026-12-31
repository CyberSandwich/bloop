// The Spend tab: the month's spend against its budget, and each priced meter, from the breaker's latest report.
import { card, gauge, note, redraw, row } from "../auth/cards.js";
import { ADMIN as T } from "../core/copy-admin.js";
import { PUBLIC as P } from "../core/copy-public.js";
import { el } from "../core/ui.js";
import { showShare } from "../library/storage.js";
import { dateLabel } from "../shared/date.js";
import { fault, read } from "./kit.js";

const usd = (/** @type {number} */ n) => `$${n.toFixed(2)}`;
const count = (/** @type {number} */ n) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });
const gb = (/** @type {number} */ bytes) => `${count(bytes / 1e9)} GB`;

/** The month's cost against its limit, in the page's top row. @param {{monthToDateUsd: number, budgetUsd: number}} r */
const showMonth = (r) =>
  showShare(
    T.monthUsed(usd(r.monthToDateUsd), usd(r.budgetUsd).replace(".00", "")),
    r.budgetUsd ? r.monthToDateUsd / r.budgetUsd : 1,
  );

/** @param {HTMLElement} host @returns {Promise<unknown>} */
export async function mount(host) {
  const res = await read("/api/admin/spend");
  if (!res.ok) return fault(host, res, () => mount(host), T.spend);
  const r = res.value.report;
  if (!r) return redraw(host, [card("p-spend", T.spend, [note(T.spendNone)])]);
  showMonth(r);
  const storage = r.gauges[0];
  const now = new Date();
  const nextMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  const figures = [
    card("p-spend", T.month, [
      row({
        name: T.spent(usd(r.monthToDateUsd), usd(r.budgetUsd)),
        line: T.onTrack(usd(r.projectedUsd), dateLabel(nextMonth)),
        end: [r.budgetUsd > 0 && gauge(r.monthToDateUsd / r.budgetUsd)],
      }),
      row({
        name: T.storage,
        line: storage ? T.storedLine(gb(storage.value), gb(storage.stopAt)) : T.storageNone,
        end: [storage && gauge(storage.value / storage.stopAt)],
      }),
      row({ name: T.unmeasured, line: r.unmeasured.join(", ") }),
    ]),
    // On a budget of their own, in no figure above.
    ...(r.visitors
      ? [
          card("p-visitors", P.visitors, [
            row({
              name: P.today(usd(r.visitors.todayUsd), usd(r.visitors.dayLineUsd)),
              line: P.brake[r.visitors.state],
              end: [r.visitors.dayLineUsd > 0 && gauge(r.visitors.todayUsd / r.visitors.dayLineUsd)],
            }),
            row({
              name: P.thisMonth(usd(r.visitors.monthUsd), usd(r.visitors.monthLineUsd)),
              end: [r.visitors.monthLineUsd > 0 && gauge(r.visitors.monthUsd / r.visitors.monthLineUsd)],
            }),
          ]),
        ]
      : []),
  ];
  const meters = [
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
  ];
  redraw(host, [...figures, ...meters]);
}
