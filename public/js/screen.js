// The room screen (/s): the QR and typed code, the session through its Screen object, the fallbacks; the viewer. This
// file wires the parts: screen-state (page state), screen-qr (QR fit), screen-code (code and ring), screen-paint
// (what shows), screen-boot (the session and the buttons).
import { el } from "./core/ui.js";
import { createLauncher } from "./launcher.js";
import { createResidue } from "./residue.js";
import { createBoot } from "./screen-boot.js";
import { createPaint } from "./screen-paint.js";
import { api, DEMO, s, serverNow, shownHere, store } from "./screen-state.js";
import { createLazyViewer, fetchOpen } from "./viewer-lazy.js";

const viewer = createLazyViewer({
  relink: (item) => launcher.relink(item),
  bundle: (item) => launcher.bundle(item),
  onChange: () => paint.render(),
  tapped: () => boot.report(),
  drawn: (view) => boot.drawn(view),
  busy: () => boot.reporting(),
  now: serverNow,
});

const launcher = createLauncher({
  api,
  sid: () => s.sid,
  assign: (url) => (DEMO ? fetchOpen(url) : location.assign(url)),
  openWindow(url, item, mode) {
    if (DEMO || shownHere(item)) return viewer.take(url, item, mode);
    const win = window.open(url, "bloop-pdf");
    if (win) import("./screen-watch.js").then((m) => m.watchWindow(launcher.pdfWindow)).catch(() => {});
    return win;
  },
  startDownload(url) {
    const a = el("a", { href: url, download: "" });
    document.body.append(a);
    a.click();
    a.remove();
  },
  hasGesture: () => DEMO || (navigator.userActivation?.isActive ?? true),
  report: (mode) => DEMO || (s.channel?.send({ t: "launched", mode }) ?? false),
  onChange: () => paint.render(),
});

const residue = createResidue({
  store,
  launcher,
  storage: (() => {
    try {
      return globalThis.sessionStorage;
    } catch {
      return null;
    }
  })(),
  cleanUrl: () => history.replaceState(null, "", location.pathname + location.search),
});

const paint = createPaint({ viewer, launcher });
const boot = createBoot({ viewer, launcher, residue, paint });
boot.start();
