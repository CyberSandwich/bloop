// A dead end on the phone: its words, the part that draws it and the support mail in its line, and what stands around it as on
// every page of cards: Help, the demo, the mark. Lazy: phone.js asks for it as the page starts.
/** @import {PhoneCopy, PhonePage} from "../types.js" */
import { didntLoad } from "../core/did-not-load.js";
import { floatMark } from "../core/mark.js";
import { message } from "../core/message.js";
import { MESSAGE_ICONS } from "../core/message-icons.js";
import { styled } from "../core/sheet.js";
import { refOf } from "../core/store.js";
import { solved, toast } from "../core/toast.js";
import { byId, el, icon } from "../core/ui.js";
import { supportMail } from "../shared/support.js";

export { endCopy } from "../core/copy-ends.js";

/** A dead end is up. */
let up = false;

/** Made with the first of them, and out of the page while none shows. @type {{help: HTMLElement, demo: HTMLElement, mark: HTMLElement} | null} */
let around = null;
const make = () => ({
  // Under the number step too: only a session has End in its place.
  help: el(
    "a",
    { class: "framed", id: "help", href: "/help", target: "_blank", rel: "noopener", "data-feature": "phone-help" },
    ["Help"],
  ),
  // The narrowest phones have room for its last word (phone-ends.css).
  demo: el("a", { class: "framed", id: "demo", href: "/demo", "aria-label": "Try the Demo", "data-action": "demo" }, [
    icon(MESSAGE_ICONS.play),
    el("span", {}, [el("span", {}, ["Try the "]), "Demo"]),
  ]),
  mark: el("div", { id: "mascot" }),
});

/** The mark has its place and moves from it. */
let floats = false;

/** Puts them round the card, or takes them away. @param {boolean} end @param {boolean} step the number step shows @param {boolean} [demo] */
function surround(end, step, demo) {
  if (!end && !step) {
    for (const it of Object.values(around ?? {})) it.remove();
    return;
  }
  around ??= make();
  const { help, mark } = around;
  const main = byId("main");
  // A node put where it already stands would lose its focus, and the mark its bob.
  if (!help.isConnected) byId("top").append(help);
  if (!end || !demo) around.demo.remove();
  else if (!around.demo.isConnected) help.before(around.demo);
  if (!end) return mark.remove();
  if (!mark.isConnected) main.before(mark);
  if (!floats) floatMark(mark);
  floats = true;
}

/** Whether this phone has a camera the page may ask for; asking for it waits for the tap. */
const camera = Promise.resolve(globalThis.navigator?.mediaDevices?.enumerateDevices?.()).then(
  (all) => !!all?.some(({ kind }) => kind === "videoinput"),
  () => false,
);

/** Scan Code, where there is a camera. @param {PhonePage} c @param {{render: () => void, scanned: (code: string) => void}} page */
export function offerScan(c, page) {
  let asked = false;
  /** @type {() => void} */
  let cancel = () => {};
  void camera.then((has) => {
    if (!has) return;
    c.camera = "there";
    page.render();
  });
  byId("actions").addEventListener("click", (e) => {
    const id = e.target instanceof Element && e.target.closest("[data-action]")?.getAttribute("data-action");
    if (id === "scan-stop") cancel();
    // A second tap while the first still loads adds none.
    if (id !== "scan" || asked) return;
    asked = true;
    // The motion's own tokens too: the picture folds as a list's rows do.
    Promise.all([import("./scan.js"), styled("/css/scan.css"), styled("/css/library-motion.css")])
      .then(
        ([{ scan }]) => {
          if (c.camera === "there") cancel = scan(c, page);
        },
        () => toast(didntLoad("Scan Code")),
      )
      .finally(() => {
        asked = false;
      });
  });
}

/** The support mail a dead end's Help or line opens. @param {PhoneCopy} copy @param {PhonePage} c */
const mailOf = (copy, c) =>
  supportMail(copy.title, {
    Page: "/a",
    Room: refOf(c.pid ?? ""),
    State: String(c.error),
    Error: c.fault,
    Time: new Date().toISOString(),
    Browser: navigator.userAgent,
  });

/** Draws the state's face, or takes the last one off. @param {PhoneCopy} copy @param {PhonePage} c @param {boolean} [step] the number step shows */
export function draw(copy, c, step = false) {
  // By id: the chooser (phone/choose.js) holds the words in its own shell, and puts them back later in the same render.
  // In a session that goes on (`ends`) the buttons keep the page's top row, so the words alone are the card.
  const [main, flow] = [byId("main"), byId("flow")];
  (copy.ends ? main : flow).classList.toggle("msg", false);
  const end = !!copy.face && !copy.ends;
  // Help first: the message part leads it to the mail.
  surround(end, step, copy.demo);
  message(copy.ends ? flow : main, copy.face, flow, copy.face ? mailOf(copy, c) : "");
  const came = end && !up;
  up = end;
  // What a toast still asks for went with the page under it; one raised on the dead end itself stays.
  if (came) solved();
}
