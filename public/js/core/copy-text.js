// A text to the clipboard (a module's button's `data-copy`, a game's link), or to a sheet it can be copied from by hand.
import { toast } from "./toast.js";

/**
 * In the tap itself, since a browser gives the clipboard to a tap alone.
 * @param {string} label the button's words, the sheet's title @param {string} text
 * @param {{title: string, body: string}} said the toast of a copy that worked; its line says what a failed one was of too
 * @param {() => boolean} live whether its page still stands once the sheet could open
 */
export const copyText = (label, text, said, live) =>
  (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject())
    .then(
      () => void toast(said),
      async () => {
        const { openTextSheet } = await import("./text-sheet.js");
        return live() ? openTextSheet(label, text) : undefined;
      },
    )
    .catch(() => void toast({ title: "Couldn't Copy", body: said.body, tone: "error" }));
