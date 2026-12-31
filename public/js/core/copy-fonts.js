// The words on fonts a deck names and Bloop has not: a warning in the Library's details (library/detail.js) and over the
// phone's Approve (phone/warnings.js). Said before the deck is shown, never on the room screen.

/** @param {readonly string[]} names @returns {{names: string, one: boolean} | null} null with none missing */
function missing(names) {
  // "Aptos Display" beside "Aptos" is one font to a person.
  const fonts = [...new Set(names)].filter((n) => !names.some((other) => n.startsWith(`${other} `)));
  const [first, second] = fonts;
  if (!first) return null;
  if (!second) return { names: first, one: true };
  return { names: `${first} and ${fonts.length === 2 ? second : `${fonts.length - 1} more fonts`}`, one: false };
}

/** @param {readonly string[]} names @returns {[title: string, line: string] | null} */
export function fontsWarning(names) {
  const m = missing(names);
  return m && [`${m.names.replace("more fonts", "More Fonts")} ${m.one ? "Is" : "Are"} Missing`, "Text may move"];
}
