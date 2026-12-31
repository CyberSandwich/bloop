# Chess

## What It Does
A game of chess by the full rules, both sides on one device or on the owner's phone, or each player on a phone of their
own, the board on the big screen. No lessons, no opponent, no analysis. The setup holds the seconds of each side and
those added per move, or no clock. Each file's head says its part; another board fits in the place of `board.js` and
`drag.js`. Every page that shows a game loads `rules.js`, and chess.js with it: in a session for its version alone, as the
Worker plays the moves there; in the library to play them. `seats.js` is for the Worker alone.

## Messages
The acts in `rules.js`: move, by its squares ("e2e4", "e7e8q"); draw, which claims one when the rules allow it and else
is agreed; resign, by the side to move; pause and go, for the clock. Undo and a new game are the core's.

A player moves and resigns in their own turn. Their draw is an offer: the other accepts it with a draw, or declines it
with a move. Each act names the board it was made on (`at`, the `place` shown) and counts on no other. The clock, Undo
and Reset stay the owner's; after a stopped clock, Undo included, the players wait for Resume.

## State
The moves in chess notation, how the game ended, and the clock of `../kit/clock.js`; no position, it is worked out from
the moves. The clock starts with White's first move and stands after Undo and in a saved game. `seats.js` adds the side
whose offer stands. Mate, stalemate, too few pieces, five times the same position and 75 quiet moves end a game by
themselves; three times and 50 moves are offered as a claim. Time runs out without an act, and every page reads it from
the clock.

Not covered: a blocked position where nobody can mate is not seen, the players agree a draw. On time only a king alone
counts as unable to win: then it is a draw.

## Limits
`limits`, `LONGEST` and `MOST` in `rules.js`. At `LONGEST` a game stops without a result.

## The Library It Uses
`public/js/vendor/chessjs-180fe45e/` is chess.js 1.4.0 by Jeff Hlywa (github.com/jhlywa/chess.js, BSD-2-Clause), from the npm
package `chess.js`. Look there for a newer version before each release, and write these lines anew with it. The sha256 of
the package as fetched, then of `chess.js`:
- dce92e280439d7a16f645be94f22e6da50e579a1f3011d0a2381755bfe2c2ef7
- 0fd3d85b712fd650987416ebdc9e85a97406dbc69cb759a2179e96cc7770f16d

## Test
`test/modules/all.test.ts` with `test/modules/examples/chess.json`. The players,
through the server: `test/seats.test.ts`.
