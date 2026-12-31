// Back on a page of cards goes one step back to the page of this site it was opened from; opened by itself, or in a browser
// that cannot tell, its link leads on.

/** @param {HTMLElement} link @param {() => boolean} [first] another way to leave, asked first: whether it left */
export function stepBack(link, first = () => false) {
  link.addEventListener("click", (e) => {
    if (first()) return e.preventDefault();
    if (!("navigation" in window && window.navigation.canGoBack)) return;
    e.preventDefault();
    history.back();
  });
}
