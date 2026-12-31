/** How long a layout waits before it follows what a person does, so that the next press, drag or slide finds it as it was, ms. */
export const WAIT = {
  /** a button pressed several times in a row, as a text's size */
  press: 2000,
  /** an edge let go */
  drag: 600,
  /** a slide that stays, after others went by */
  page: 900,
  /** the page count over a slide, after the last touch */
  count: 2000,
  /** a line that is back, before its warning goes: one that comes and goes does not blink */
  line: 1000,
};
