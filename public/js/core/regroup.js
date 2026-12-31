// A code field that regroups what is in it as it is typed, for /code and the emailed code's step.

/**
 * Writes `clean` of the field's value where it differs, the caret after the same sign as before.
 * @param {HTMLInputElement} field
 * @param {(raw: string) => string} clean what a text reads as in the field; of a text's start, the start of that
 * @returns {string} what the field holds now
 */
export function regroup(field, clean) {
  const { value } = field;
  const shown = clean(value);
  if (shown !== value) {
    const at = clean(value.slice(0, field.selectionStart ?? value.length)).length;
    field.value = shown;
    if (document.activeElement === field) field.setSelectionRange(at, at);
  }
  return shown;
}
