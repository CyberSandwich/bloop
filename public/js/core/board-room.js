// A module's phone view with room for the big screen's picture: marked `data-board`, what it shows is as large as there
// (css/module-box.css), in a session (remote-module.js) as in the Library (library/module-view.js).

/** Keeps the mark on `area` as `box` has the room. @param {Element} area @param {Element} box @returns {() => void} stops it */
export function boardRoom(area, box) {
  const fit = () => void area.toggleAttribute("data-board", box.clientWidth >= 680 && box.clientHeight >= 400);
  const sized = new ResizeObserver(fit);
  sized.observe(box);
  fit();
  return () => sized.disconnect();
}
