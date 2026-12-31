// One copy for the Worker's length route and the phone's Change End Time question.

/** The shortest length the phone may set (`POST /api/session/length`). */
export const MIN_LENGTH_SECONDS = 60;

/** A preset's length the route takes: at least the minimum, at most the mode's cap. @param {number} seconds @param {number} maxSeconds */
export const clampLength = (seconds, maxSeconds) => Math.min(Math.max(seconds, MIN_LENGTH_SECONDS), maxSeconds);
