// What a person does to reach a state, driven on the page that is showing (states.js).

/** The first element for `selector`, or null after `ms`. @param {string} selector */
async function appears(selector, ms = 8000) {
  for (let waited = 0; waited < ms; waited += 50) {
    const found = document.querySelector(selector);
    if (found) return found;
    await new Promise((done) => setTimeout(done, 50));
  }
  return null;
}

/** @param {{click?: string, clickAll?: string, type?: [string, string], swipe?: [string, number]}[]} steps swipe: a drag of dx px across the element */
export async function walk(steps) {
  for (const step of steps) {
    if (step.swipe) {
      const node = await appears(step.swipe[0]);
      if (node) {
        const box = node.getBoundingClientRect();
        const at = (/** @type {string} */ type, /** @type {number} */ dx) =>
          node.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              clientX: box.left + box.width / 2 + dx,
              clientY: box.top + box.height / 2,
            }),
          );
        at("pointerdown", 0);
        at("pointerup", step.swipe[1]);
        // The next one starts after the page has changed.
        await new Promise((done) => setTimeout(done, 300));
      }
    }
    if (step.type) {
      const field = /** @type {HTMLInputElement | null} */ (await appears(step.type[0]));
      if (field) {
        field.value = step.type[1];
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
    if (step.click) /** @type {HTMLElement | null} */ (await appears(step.click))?.click();
    if (step.clickAll) {
      await appears(step.clickAll);
      /** @type {HTMLElement} */ for (const node of document.querySelectorAll(step.clickAll)) node.click();
    }
  }
}
