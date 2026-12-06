// The Reports tab: triage of what visitors reported (OSA-01). A reported file is never opened here: the panel can only
// disable it (the server keeps an evidence copy first) or dismiss the report, and it is shown no file name.
import { action, chip, table, when } from "../auth/cards.js";
import { ADMIN as T } from "../core/copy-account.js";
import { el } from "../core/ui.js";
import { change, fault, read, titleOf } from "./kit.js";

/** @param {HTMLElement} host */
export async function mount(host) {
  const res = await read("/api/admin/reports");
  if (!res.ok) return fault(host, res);
  const { reports } = res.value;
  if (reports.length === 0) return host.replaceChildren(el("p", { class: "body" }, [T.reportsNone]));
  const resolve = (/** @type {any} */ r, /** @type {"disable" | "dismiss"} */ how) => async () => {
    const words =
      how === "disable" ? [T.disableAsk, T.disableLine, T.disable] : [T.dismissAsk, T.dismissLine, T.dismiss];
    const ok = await change({
      title: words[0] ?? "",
      line: words[1] ?? "",
      action: words[2] ?? "",
      rose: how === "disable",
      path: `/api/admin/reports/${encodeURIComponent(r.id)}/resolve`,
      body: { action: how },
    });
    if (ok) await mount(host);
  };
  const file = (/** @type {any} */ r) => async () => {
    const ok = await change({
      title: T.ncaAsk,
      line: T.ncaLine,
      action: T.ncaFile,
      path: `/api/admin/reports/${encodeURIComponent(r.id)}/nca`,
      key: "reference",
      label: T.ncaLabel,
      max: 64,
    });
    if (ok) await mount(host);
  };
  host.replaceChildren(
    table(
      [T.colReceived, T.colCategory, T.colDetail, T.colState, T.colActions],
      reports.map((/** @type {any} */ r) => [
        [when(r.createdAt)],
        [titleOf(r.category)],
        [r.detail],
        [
          r.status === "open" ? chip(T.open) : chip(titleOf(r.resolution ?? "resolved"), "mint"),
          ...(r.ncaFiled ? [chip(T.ncaFiled, "mint")] : []),
        ],
        [
          ...(r.status === "open"
            ? [
                ...(r.hasFile ? [action(T.disable, "admin-report-disable", resolve(r, "disable"))] : []),
                action(T.dismiss, "admin-report-dismiss", resolve(r, "dismiss")),
              ]
            : []),
          ...(r.ncaFiled ? [] : [action(T.ncaFile, "admin-report-nca", file(r))]),
        ],
      ]),
    ),
  );
}
