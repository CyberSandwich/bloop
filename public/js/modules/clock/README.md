# Clock

## What It Does
One module with three faces: a chess clock (two sides), a timer and a stopwatch. A file's setup names the face, and
for a clock with a time the seconds of each side; a chess clock adds its own seconds per move to each side, and once
before move one, so 3+2 starts at 3:02. A timer past its time counts on behind a plus.

## Messages
The acts in `rules.js`: start and pause; press, by the side whose clock runs (chess); more, a minute for one side;
other, which hands the turn to the other side (chess); set, own times while nothing runs, which makes a fresh clock.

## State
The face, the clock of `../kit/clock.js` (what each side had left at a stored moment, and whose runs), whose turn
Start runs, and the added time. Nothing ticks on the server; a saved game is stopped.

## Limits
`limits` and `MOST` in `rules.js`. No steps back: an old state would hand back time that has passed. The bell rings on
the phone alone and is off until tapped; nothing keeps it on over a reload.

## Test
`test/modules/all.test.ts` with `test/modules/examples/clock.json`.
In the gallery: the states `m-clock-*`.
