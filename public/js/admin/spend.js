// The Spend tab: the month's spend against its budget, and each priced meter, from the breaker's latest report.
import { card, table } from "../auth/cards.js";
import { ADMIN as T } from "../core/copy-account.js";
import { textRow } from "../core/rows.js";
import { fault, read } from "./kit.js";

const usd = (/** @type {number} */ n) => `$${n.toFixed(2)}`;
const count = (/** @type {number} */ n) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });

/** @param {HTMLElement} host */
export async function mount(host) {
  const res = await read("/api/admin/spend");
  if (!res.ok) return fault(host, res);
  const r = res.value.report;
  if (!r) return host.replaceChildren(card("p-spend", T.spend, [textRow(T.spendNone, "")]));
  host.replaceChildren(
    card("p-spend", T.spend, [
      textRow(r.month, T.spendLine(usd(r.monthToDateUsd), usd(r.budgetUsd), usd(r.projectedUsd))),
      table(
        [T.colMeter, T.colToday, T.colMonth, T.colCost],
        r.meters.map((/** @type {any} */ m) => [
          [m.label],
          [`${count(m.today)} ${m.unit}`],
          [`${count(m.monthToDate)} ${m.unit}`],
          [usd(m.monthToDateUsd)],
        ]),
      ),
    ]),
  );
}
