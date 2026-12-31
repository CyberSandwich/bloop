// Whose clock a film on the big screen goes by (VID-06): its own once it has said where it is, else the server's. For a
// film (viewer-video.js) and a video site's player (viewer-link.js) alike.
/** @import {Tune} from "./viewer-media.js" */
import { filmAt } from "./shared/film.js";

/** How far, in seconds, a film may be from the server's clock before it goes there, or says where it is instead. */
const APART = 1;

/** @param {() => number} time the second the film is at */
export function filmClock(time) {
  /**
   * The place told last while it played, when by this page's clock, and the server's stamp on it, which is a round trip late.
   * @type {{time: number, at: number, since?: number | undefined} | null}
   */
  let said = null;
  /** Whether `want` is the film's own word come back: it goes by its own clock then, not by the stamp. @param {Tune} want */
  const own = (want) => {
    if (!said || !want.play || want.time !== said.time) return false;
    said.since ??= want.since;
    return want.since === undefined || said.since === want.since;
  };
  return {
    /** Where it is, as the server is told. @param {boolean} playing */
    place(playing) {
      const at = time();
      said = playing ? { time: at, at: Date.now() } : null;
      return at;
    },
    /** @param {Tune} want @param {() => number} now the server's clock */
    follow(want, now) {
      const mine = own(want);
      const spot = () => filmAt(mine && said ? { ...want, since: now() - (Date.now() - said.at) } : want, now());
      return {
        /** It stood still, held here, while the server's clock ran on. */
        held: want.play && want.since === undefined && !mine,
        /** The second it should be at. */
        spot,
        /** Whether it is there. Never where nobody has said where that is. */
        there: () => Math.abs(time() - (spot() ?? Number.NaN)) <= APART,
      };
    },
  };
}
