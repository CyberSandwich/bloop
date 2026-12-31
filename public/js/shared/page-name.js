// The form of a public page's name, one file for the browser and the Worker: the page says at once that a name has the
// wrong form, and only the server says whether it is reserved or taken (src/shared/public/names.ts, GET /api/page/name).

/** The form of every name that exists: 3 to 30 of a-z, 0-9 and single hyphens inside; not digits alone. */
const FORM = /^(?=.{3,30}$)(?=.*[a-z])[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The shortest name that can be taken. Never part of FORM: pages with a shorter name are still served. */
const NEW_MIN = 5;

/** The longest name, for the field's `maxlength`. */
export const PAGE_NAME_MAX = 30;

/** What was typed, as a name is kept. @param {string} typed */
export const nameOf = (typed) => typed.trim().toLowerCase();

/** Whether `name`, as `nameOf` gives it, has the form of a name. @param {string} name */
export const isPageName = (name) => FORM.test(name);

/** Whether `name`, as `nameOf` gives it, has the form of a name to take or change to. @param {string} name */
export const isNewPageName = (name) => name.length >= NEW_MIN && isPageName(name);
