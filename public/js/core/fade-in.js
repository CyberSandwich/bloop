// A picture still on its way fades in as it lands (components.css `img.thumb.loading`); one already decoded shows at once.
/** @param {HTMLImageElement} img with its src set @returns {HTMLImageElement} */
export function fadeIn(img) {
  if (!img.complete) {
    img.classList.add("loading");
    img.addEventListener("load", () => img.classList.remove("loading"), { once: true });
  }
  return img;
}
