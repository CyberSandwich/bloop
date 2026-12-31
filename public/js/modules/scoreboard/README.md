# Scoreboard

## What It Does
Two to eight teams, each with a name and points, large on the Screen. A sport is a preset and not code: the setup
names the teams and what one tap can give.

## Messages
The acts in `rules.js`: add, a step of the setup up or down, or one back to mend a wrong tap; name, which renames a
team.

## State
Each team's name and points, and the steps. Points never go below 0.

## Limits
`limits` and `MOST` in `rules.js`. Sets, serves and periods are not kept; Undo (the page's button) takes back taps.

## Test
`test/modules/all.test.ts` with `test/modules/examples/scoreboard.json`. In the gallery: the states `m-score-*`.
