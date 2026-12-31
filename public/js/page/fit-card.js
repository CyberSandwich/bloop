// The name card over a page's list, on Your Page and on the public one: its picture is as tall as the words beside it,
// which CSS cannot say of a square (its width would follow its height).
/** @param {HTMLElement} card `header.fm-page` @param {HTMLElement} words */
export const fitCard = (card, words) =>
  new ResizeObserver(() => card.style.setProperty("--words", `${words.offsetHeight}px`)).observe(words);
