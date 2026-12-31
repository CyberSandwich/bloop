// Files are added over the session, which stays behind (choose.css): out of reach, and as it was left.
import { byId } from "../core/ui.js";

/** Files are being added over the session. */
let lifted = false;
/** Puts the session behind the app's box, out of reach, or back in its place. What is scrolled there stays so. @param {boolean} over */
export function lift(over) {
  if (lifted === over) return;
  const main = byId("main");
  lifted = over;
  const at = [...main.querySelectorAll("*")].flatMap((box) =>
    box.scrollTop || box.scrollLeft ? [{ box, top: box.scrollTop, left: box.scrollLeft }] : [],
  );
  const box = byId("over");
  if (over) box.before(main);
  else byId("top").after(main);
  main.inert = over;
  document.body.classList.toggle("is-adding", over);
  for (const [name, value] of Object.entries({ role: "dialog", "aria-modal": "true", "aria-label": "Add Items" }))
    if (over) box.setAttribute(name, value);
    else box.removeAttribute(name);
  for (const { box: b, top, left } of at) b.scrollTo({ top, left });
  // It was there all along: nothing in it arrives again.
  for (const run of main.getAnimations({ subtree: true }))
    if (Number.isFinite(run.effect?.getComputedTiming().endTime)) run.finish();
}
