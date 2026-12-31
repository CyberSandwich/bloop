// What /report adds when a public page opened it: what the report is about by its title, and Back to that page. Loaded only then.
import { authConfig, namedReport } from "./auth/net.js";
import { COPY } from "./core/copy-report.js";
import { byId } from "./core/ui.js";

/** A public page's name in an address, as wide as names go (src/shared/public/names.ts). */
const NAME = /^[a-z0-9-]{3,30}$/;

/**
 * @param {Record<string, string>} about `item` or `page`, its shape checked by report.js
 * @param {string} from the name of the page, as the address gives it
 * @param {(line: string) => void} named takes the head's line once the title is read
 */
export function opened(about, from, named) {
  void namedReport(String(new URLSearchParams(about))).then((res) => {
    if (res.ok && res.value.title && !byId("report-form").hidden) named(COPY.lineNamed(res.value.title));
  });
  const path = about.item ? `i/${about.item}` : NAME.test(from) ? from : "";
  if (!path) return;
  // The public site's address is the server's own word, never the link's.
  void authConfig().then((res) => {
    if (res.ok && res.value.publicPages) byId("back").setAttribute("href", `${res.value.publicPages}/${path}`);
  });
}
