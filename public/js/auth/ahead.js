// Passkey options asked for ahead of the tap. Apart from rules.js, which /invite loads before anything is tapped.

/** How long they are good: under the server's challenge lifetime (CHALLENGE_TTL_MS, 5 min, src/worker/auth/webauthn.ts). */
export const OPTIONS_FRESH_MS = 240_000;

/**
 * `warm` gives the answer held, asking first where none is; `take` gives it away, a new one where the server would refuse
 * the held one by now.
 * @template T @param {() => Promise<T>} ask
 */
export function ahead(ask) {
  /** @type {Promise<T> | null} */
  let held = null;
  let at = 0;
  const warm = () => {
    if (!held) at = Date.now();
    held ??= ask();
    return held;
  };
  const take = () => {
    if (Date.now() - at >= OPTIONS_FRESH_MS) held = null;
    const got = warm();
    held = null;
    return got;
  };
  return { warm, take };
}
