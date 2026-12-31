// The page a visitor to a member page gets in preview when no member is behind the request (src/worker/pages.ts); its words
// are its HTML's. It is served at the address that was asked for, so Log In carries that address as `next`
// (auth/signin.ts `safeNext`).

import { byId, focusTitle } from "./core/ui.js";

const go = byId("go");
go.setAttribute("href", `/signin?next=${encodeURIComponent(location.pathname + location.search)}`);
// Hidden until here: pressed before, it would lose that address.
go.hidden = false;
focusTitle(byId("title"));
import("./core/mark.js").then((m) => m.floatMark(byId("mascot"))).catch(() => {});
