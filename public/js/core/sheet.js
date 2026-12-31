// A lazy part's stylesheet, apart from lazy.js so a page that wants only this carries no toast.

/** @type {Record<string, Promise<void> | undefined>} */
const sheets = {};

/** The sheet of the build this module came from (/v/<build>/css/...), whatever page loaded it. @param {string} href a path from the site root, "/css/x.css" */
const sheetUrl = (href) => {
  if (!href.startsWith("/")) throw new Error(`sheet ${href} must be a path from the site root`);
  return new URL(`../..${href}`, import.meta.url).pathname;
};

/** Never rejected: a failed load shows the part unstyled, and the next call tries again. */
export const styled = (/** @type {string} */ href) =>
  (sheets[href] ??= new Promise((done) => {
    const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href: sheetUrl(href) });
    link.onload = () => done();
    link.onerror = () => {
      link.remove();
      sheets[href] = undefined;
      done();
    };
    document.head.append(link);
  }));
