// Lowercase hex, two digits a byte: the one encoder for the Worker (src/worker/ids.ts re-exports it) and the pages.

/** @param {ArrayBuffer | Uint8Array} bytes @returns {string} */
export const toHex = (bytes) =>
  Array.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
