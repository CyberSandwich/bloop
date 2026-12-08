// Which files of a build are immutable units: shared by the build's hash check and the `_headers` writer.

/**
 * The immutable units of public/ (ADR 0023): each file in fonts/ and js/vendor/, and each folder in js/vendor/ and
 * js/workers/ (a script directly in js/workers/ is not one). A unit is served `immutable`, so it changes only by
 * getting a new name: the name ends in `-<8 hex>`, the start of the SHA-256 of its built bytes, before any extension.
 * The hash is of what is served, so a minifier upgrade renames the unit too, and a name stands for one content.
 * @param {string[]} rels paths under dist/
 * @returns {Map<string, string[]>} unit path to the files it holds
 */
export function immutableUnits(rels) {
  /** @type {Map<string, string[]>} */
  const units = new Map();
  for (const rel of rels) {
    const unit = /^(fonts\/[^/]+|js\/vendor\/[^/]+|js\/workers\/[^/]+(?=\/))/.exec(rel)?.[1];
    if (unit) units.set(unit, [...(units.get(unit) ?? []), rel]);
  }
  return units;
}
