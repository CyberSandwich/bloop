// The scoreboard's rules: two to eight teams with a name and points; what one tap gives is the setup's.
/** @import {Rules} from "../contract.js" */

/**
 * @typedef {{teams: string[], steps: number[]}} Setup
 * @typedef {{teams: {name: string, points: number}[], steps: number[]}} State
 * @typedef {{do: "add", team: number, by: number} | {do: "name", team: number, name: string}} Act
 */

export const MOST = { teams: 8, name: 24, points: 9999, step: 100, steps: 3 };

/** A name as it is shown: one line, cut to length; null when nothing is left. @param {unknown} raw */
function nameOf(raw) {
  if (typeof raw !== "string") return null;
  const name = [...raw.replace(/[\p{Cc}\p{Cs}\s]+/gu, " ").trim()].slice(0, MOST.name).join("");
  return name.trim() || null;
}

/** @param {unknown} list @returns {list is number[]} */
const stepsOk = (list) =>
  Array.isArray(list) &&
  list.length >= 1 &&
  list.length <= MOST.steps &&
  list.every((n) => Number.isInteger(n) && n >= 1 && n <= MOST.step);

/** @param {unknown} list @returns {list is unknown[]} */
const teamCount = (list) => Array.isArray(list) && list.length >= 2 && list.length <= MOST.teams;

/** @type {Rules<Setup, State, Act>} */
export default {
  id: "scoreboard",
  version: 1,
  limits: { state: 1024, act: 200, undo: 20 },
  setup(raw) {
    const { teams, steps } = /** @type {Record<string, unknown>} */ (raw ?? {});
    if (!teamCount(teams) || !stepsOk(steps)) return null;
    const names = teams.map(nameOf);
    return names.includes(null) ? null : { teams: /** @type {string[]} */ (names), steps: [...steps] };
  },
  load(raw) {
    const { teams, steps } = /** @type {Record<string, unknown>} */ (raw ?? {});
    if (!teamCount(teams) || !stepsOk(steps)) return null;
    const read = teams.map((team) => {
      const { name, points } = /** @type {Record<string, unknown>} */ (team ?? {});
      const clean = nameOf(name);
      return clean && Number.isInteger(points) && Number(points) >= 0 && Number(points) <= MOST.points
        ? { name: clean, points: Number(points) }
        : null;
    });
    return read.includes(null) ? null : { teams: /** @type {State["teams"]} */ (read), steps: [...steps] };
  },
  act(raw) {
    const { do: what, team, by, name } = /** @type {Record<string, unknown>} */ (raw ?? {});
    if (!Number.isInteger(team) || Number(team) < 0 || Number(team) >= MOST.teams) return null;
    if (what === "add")
      return Number.isInteger(by) && by !== 0 && Math.abs(Number(by)) <= MOST.step
        ? { do: what, team: Number(team), by: Number(by) }
        : null;
    const clean = what === "name" ? nameOf(name) : null;
    return clean ? { do: "name", team: Number(team), name: clean } : null;
  },
  start: ({ teams, steps }) => ({ teams: teams.map((name) => ({ name, points: 0 })), steps: [...steps] }),
  apply(s, a) {
    const team = s.teams[a.team];
    if (!team) return null;
    let next = team;
    if (a.do === "name") next = a.name === team.name ? team : { ...team, name: a.name };
    else {
      // One back is always there to mend a wrong tap; more than the setup's steps is not.
      if (a.by !== -1 && !s.steps.includes(Math.abs(a.by))) return null;
      const points = Math.min(MOST.points, Math.max(0, team.points + a.by));
      next = points === team.points ? team : { ...team, points };
    }
    return next === team ? s : { ...s, teams: s.teams.map((t, i) => (i === a.team ? next : t)) };
  },
};
