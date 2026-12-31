// When a write asks for a fresh proof and runs again. By itself, apart from any DOM: /account needs it at first load and none of
// rules.js, and a test can run it.

/**
 * Runs a write; one answered `reauth_required` asks for a fresh proof and runs once more, and never a third time. A
 * proof that was put away returns the first answer marked `away`: nothing ran again, and there is nothing to say.
 * @template {{ok: boolean, error?: string}} R
 * @param {() => Promise<R>} call @param {() => Promise<boolean>} prove
 * @returns {Promise<R>}
 */
export async function withStepUp(call, prove) {
  const first = await call();
  if (first.ok || first.error !== "reauth_required") return first;
  return (await prove()) ? call() : Object.assign(first, { away: true });
}
