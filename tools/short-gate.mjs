// Whether the gate may take its short run (gate.mjs): every change since origin/main, committed or not, is under
// content/. Anything else, or a git that does not answer (no origin/main), is the full gate.

/** @param {(args: string[]) => { ok: boolean, out: string }} git @returns {boolean} */
export function contentOnly(git) {
  const answers = [
    // A moved file counts at both ends.
    git(["diff", "--name-only", "--no-renames", "origin/main"]),
    git(["ls-files", "--others", "--exclude-standard"]),
  ];
  if (answers.some((a) => !a.ok)) return false;
  const files = answers.flatMap((a) => a.out.split("\n").filter(Boolean));
  return files.length > 0 && files.every((f) => f.startsWith("content/"));
}
