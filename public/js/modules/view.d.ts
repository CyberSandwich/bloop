// What a module's stage.js and remote.js are, and its line in index.js.
import type { AnyRules, Who } from "./contract.js";

/**
 * Default export of stage.js (big screen) and remote.js (phone). `draw` gets the whole of what `see` answers, each time,
 * and puts all of it on show, also when it is what it drew last: that is how a refused move goes back to its place.
 * @public each module's views name it
 */
export interface View<Seen, Act> {
  mount(
    host: HTMLElement,
    io: Io<Act>,
  ): {
    draw(seen: Seen): void;
    /** The view goes. Acts it sends in here are still taken; nothing is drawn after. */
    stop(): void;
    /**
     * Save asks this first, of a view that holds words the game has not got: it sends them, and answers whether the game
     * holds all there is. False: it was refused or not heard, the view shows why, and nothing is saved.
     */
    settle?(): boolean | Promise<boolean>;
  };
}

/**
 * All a view may reach beside its host. It draws the last state it was given until the next: a lost line only delays.
 * @public each module's views name it
 */
export interface Io<Act> {
  /** Of the item in the session, or of the file in the library: the same when the view is opened again. */
  id: string;
  /**
   * Sent in order, one at a time, by an ordinary request. Every act ends in a `draw` of the state as it then is, also
   * when it was refused, changed nothing or was given up: a view may show its own tap at once and wait for that. Other
   * draws come in between; `done` is called right after its own, `heard` unless it was given up, so what stands then is
   * what came of it. An answer of the audience has no `done`.
   */
  act(act: Act, done?: (heard: boolean) => void): void;
  /** The game from its start again, as Reset does it: the owner's phone alone, for a module that has come to an end. */
  reset?: (() => void) | undefined;
  /** The server's clock. */
  now(): number;
  who: Who;
  /** Movement is off: go to the end state at once. Read at each use, it can turn true while the module stands. */
  readonly still: boolean;
  /** Read out by a screen reader. */
  say(text: string): void;
}

/** The one line a module has in index.js. Nothing of it but this line loads before the module is opened. */
export interface Entry {
  name: string;
  /** What New offers. */
  presets: { name: string; setup: unknown }[];
  /** Each preset is a kind of its own, with its own row in New; otherwise one row for the module opens them. */
  apart?: boolean;
  /** What stands in it is worth keeping: End names it while no file holds it, and offers to save it. */
  keeps?: true;
  /** Its sheet, from the site root: "/js/modules/<id>/module.css". */
  sheet?: string;
  /** For a page that plays without a session. */
  rules: () => Promise<{ default: AnyRules }>;
  // biome-ignore lint/suspicious/noExplicitAny: a table of modules cannot name each one's own types
  stage: () => Promise<{ default: View<any, any> }>;
  /**
   * For a page that shows it beside the big screen's view (library/module-view.js): what repeats that view, and is only
   * read, is marked `data-shows="face"` and gives way to it; a part with all that view has and more to press, `all`, takes
   * its place.
   */
  // biome-ignore lint/suspicious/noExplicitAny: as above
  remote: () => Promise<{ default: View<any, any> }>;
  /**
   * The phone of somebody with a seat; absent: the module has none, and no code is offered for it. A button marked
   * `data-often` stands in the page's row; there one with `data-asks` is pressed only once that question got a yes.
   * An element marked `data-line` takes the page's own word, as that nobody plays yet, before its first child (css/play.css).
   */
  // biome-ignore lint/suspicious/noExplicitAny: as above
  player?: () => Promise<{ default: View<any, any> }>;
  /**
   * The phone of anybody in the audience, for a module that `collect`s answers: `act` sends one (what shared/answer.js
   * takes), and `draw` gets what `see` shows an audience, with the phone's own answer in this round (`mine`) and whether
   * one is on its way (`sending`). What came of it the page says. The join code stands beside such a module, not over it.
   */
  // biome-ignore lint/suspicious/noExplicitAny: as above
  audience?: () => Promise<{ default: View<any, any> }>;
}
