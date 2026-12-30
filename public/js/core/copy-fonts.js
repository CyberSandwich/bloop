// The one line on fonts a deck names and Bloop has not, for the Library's details (library/detail.js) and the phone's
// chooser (phone/fonts.js): said before the deck is shown, never on the room screen.

/** @param {readonly string[]} names @returns {string} "" with none missing */
export function fontsLine(names) {
  // "Aptos Display" beside "Aptos" is one font to a person.
  const fonts = [...new Set(names)].filter((n) => !names.some((other) => n.startsWith(`${other} `)));
  const [first, second] = fonts;
  if (!first) return "";
  if (!second) return `${first} is missing here, so text may move`;
  const rest = fonts.length === 2 ? second : `${fonts.length - 1} more fonts`;
  return `${first} and ${rest} are missing here, so text may move`;
}
