# Wheel of Names

## What It Does
A lecturer pastes names, one per line, taps Spin, and the big screen draws one. A drawn name can be taken off and put
back. Up to 30 names on the wheel the Screen shows a wheel; with more, a list that rolls to the name, since no
slice could be read.

## Look
The pointer stands at the right, where the drawn name lies level. The name is said on phone and Screen when the turn
ends, by the server's clock (`waitOf`), so a page that is late or reloaded joins in. The frame around who was drawn is
the same ink on slice, row and card, and stands outside the slice, so it never covers a name. A name taken off leaves a
gap that closes, and the pointer on the line between two. A slice's colour keeps to its name; one in four is dark, so
they are told apart without colour.
## Messages
The acts in `rules.js`: set and add (the list, in several acts when it is long), spin, off, on, all. A spin while the
last one still turns draws nothing. The page's Reset puts everybody back and clears the result; the names stay.

What stands in the field goes into the game by itself, a second after typing or pasting stops, and at once with Spin,
Save and when the view goes. Whoever is on both lists stays taken off, or drawn, as before; the same name twice is
matched in order. A list that is refused or that the network lost stays in the field,
also when the wheel is opened again in the same page, and Save then writes nothing.

## State
The names, one a line; which are taken off; the line drawn last and when. The draw is made in `apply` from the core's
number.

## Limits
`MOST` in `rules.js`. A state holds 8 KB, so 300 names must average about 23 bytes. A name past `MOST.name` letters is
cut. The names are in the owner's file (after Save) and the running session, nowhere else; no seats, no code.

## Test
`test/modules/all.test.ts` with `test/modules/examples/wheel.json`. In the gallery: the states
`m-wheel-*`.
