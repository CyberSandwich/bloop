// The page a visitor to a member page gets in preview when no member is behind the request (src/worker/pages.ts). It is
// served at the address that was asked for, so Sign In carries that address as `next` (auth/signin.ts `safeNext`).

import { COPY } from "./core/copy-auth.js";
import { byId, el, focusTitle, setText } from "./core/ui.js";

const title = byId("title");
setText(title, COPY.restrictedTitle);
setText(byId("line"), COPY.restrictedLine);
const next = encodeURIComponent(location.pathname + location.search);
byId("step").replaceChildren(
  el("div", { class: "actions" }, [
    el("a", { class: "btn primary", href: `/signin?next=${next}`, "data-feature": "restricted-signin" }, [
      COPY.signInTitle,
    ]),
  ]),
);
focusTitle(title);
