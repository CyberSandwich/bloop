// The modules as the pages know them, one line each: a page reaches a module only through the import() in its line.
/** @import {Entry} from "./view.js" */

/** By module id, in the order New shows them. @type {Readonly<Record<string, Entry>>} */
export const MODULES = {
  poll: {
    name: "Poll",
    apart: true,
    presets: [
      {
        name: "Poll",
        setup: {
          chart: "column",
          questions: [{ text: "Did this make sense?", options: ["Yes", "Partly", "No"], right: [], many: false }],
        },
      },
      {
        name: "Quiz",
        setup: {
          chart: "column",
          questions: [{ text: "What is 7 × 8?", options: ["54", "56", "63", "64"], right: [1], many: false }],
        },
      },
    ],
    keeps: true,
    sheet: "/js/modules/poll/module.css",
    rules: () => import("./poll/rules.js"),
    stage: () => import("./poll/stage.js"),
    remote: () => import("./poll/remote.js"),
    audience: () => import("./poll/audience.js"),
  },
  wheel: {
    name: "Wheel of Names",
    presets: [{ name: "Wheel of Names", setup: { names: [] } }],
    keeps: true,
    sheet: "/js/modules/wheel/module.css",
    rules: () => import("./wheel/rules.js"),
    stage: () => import("./wheel/stage.js"),
    remote: () => import("./wheel/remote.js"),
  },
  scoreboard: {
    name: "Scoreboard",
    presets: [
      { name: "Two Teams", setup: { teams: ["Home", "Away"], steps: [1] } },
      { name: "Basketball", setup: { teams: ["Home", "Away"], steps: [1, 2, 3] } },
      { name: "Four Teams", setup: { teams: ["Red", "Blue", "Green", "Yellow"], steps: [1] } },
    ],
    keeps: true,
    sheet: "/js/modules/scoreboard/module.css",
    rules: () => import("./scoreboard/rules.js"),
    stage: () => import("./scoreboard/stage.js"),
    remote: () => import("./scoreboard/remote.js"),
  },
  clock: {
    name: "Clock",
    presets: [
      { name: "Chess Clock 3+2", setup: { face: "chess", time: [180, 180], add: [2, 2] } },
      { name: "Chess Clock 5+0", setup: { face: "chess", time: [300, 300], add: [0, 0] } },
      { name: "Chess Clock 10+0", setup: { face: "chess", time: [600, 600], add: [0, 0] } },
      { name: "Chess Clock 15+10", setup: { face: "chess", time: [900, 900], add: [10, 10] } },
      { name: "Chess Clock 30+0", setup: { face: "chess", time: [1800, 1800], add: [0, 0] } },
      { name: "Timer 5 Minutes", setup: { face: "timer", time: [300] } },
      { name: "Stopwatch", setup: { face: "stopwatch" } },
    ],
    sheet: "/js/modules/clock/module.css",
    rules: () => import("./clock/rules.js"),
    stage: () => import("./clock/stage.js"),
    remote: () => import("./clock/remote.js"),
  },
  chess: {
    name: "Chess",
    presets: [
      { name: "Chess 10+0", setup: { time: [600, 600], add: [0, 0] } },
      { name: "Chess 3+2", setup: { time: [180, 180], add: [2, 2] } },
      { name: "Chess 5+0", setup: { time: [300, 300], add: [0, 0] } },
      { name: "Chess 15+10", setup: { time: [900, 900], add: [10, 10] } },
      { name: "Chess 30+0", setup: { time: [1800, 1800], add: [0, 0] } },
      { name: "Chess, No Clock", setup: { time: null, add: [0, 0] } },
    ],
    keeps: true,
    sheet: "/js/modules/chess/module.css",
    rules: () => import("./chess/rules.js"),
    stage: () => import("./chess/stage.js"),
    remote: () => import("./chess/remote.js"),
    player: () => import("./chess/player.js"),
  },
};
