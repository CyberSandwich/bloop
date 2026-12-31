// What the join page has beside its first paint: how its cards give way in a low window, the sheet of what may follow them,
// and the mark. Lazy (join.js); without it the cards stand as they were painted.
import { cardFit } from "../core/card-fit.js";
import { floatMark } from "../core/mark.js";
import { styled } from "../core/sheet.js";
import { byId, icon } from "../core/ui.js";

void floatMark(byId("mascot"));
await Promise.all(["/css/column.css", "/css/cards-fit.css"].map(styled));
// Help is its icon alone where a low window has no room for the word (cards-fit.css `between`).
byId("help").append(
  icon([["circle", { cx: "12", cy: "12", r: "10" }], "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3", "M12 17h.01"]),
);

/** Stands the cards as the window allows; for the page to run whenever they change. The field keeps 120 px of a nickname. */
export const arrange = cardFit(byId("card"), 120);
