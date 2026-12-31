# Poll

## What It Does
A list of questions to a room, one on show: a choice of one answer or several, or a short text, whose words stand as a
cloud. A question with a right answer is a quiz. The owner leads each through ready, open, closed and shown, tells the
right answer apart, and may vote again: both votes then stand side by side. Short text is off until `crowd_text` is on.

## Messages
The owner's acts in `rules.js`: write, drop and go for the questions; open, close, show, tell and again for a vote; many
and chart; word, which lets one word of the audience onto the Screen or hides it. Questions are typed as plain lines
(`lines.js`). An answer is no act: the Crowd takes it (`shared/answer.js`), counts, and `counted` gets the totals alone.

Questions typed and not added go into the poll by themselves with Save, Present, End and when the view goes. One that the
poll cannot take stays in the field with why, also when the poll is opened again in the same page, and Save then writes
nothing.

## State
Per question its text, answers, right ones, phase, vote number, totals and those of the vote before. Never who. `see`
keeps the totals from everybody, the owner too, until Show; the right answer until Show Answer, and what words wait for
the owner's tap from all but the owner. `run` is new with each vote that opens, so no
answer counts in another one, after Undo either. A saved poll
has its totals; an open vote lies closed, and words nobody let through are gone.

## Limits
`limits` and `MOST` in `rules.js`. A question that leaves no room for its totals is refused, and so is a result of under
five answers until the owner says so again. Of a text's words only as many are kept as fit `MOST.words`.

## Test
`test/modules/poll.test.ts` for the rules, `test/answers.test.ts` for the room, `test/ask.test.ts` for the phone,
`test/modules/all.test.ts` with `test/modules/examples/poll.json`. In the gallery: the states `m-poll-*`.
