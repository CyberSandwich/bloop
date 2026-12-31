// Which nicknames look alike, and which hold a word that may not stand in one. Whole words only, so a name with such a word
// inside it passes. The list is a vendored one (blocked-words.LICENSE.txt), read by the Worker alone, with what it lacks
// and without the given names it holds. Pure. Its folding is its own: that of page names (shared/public/names.ts) knows a
// to z alone and reads rn as m, which would refuse real names here.
import LISTED from "./blocked-words.json";

/** Names people have, and one word for oneself, that the list holds too. */
const NAMES = "dick jesus haji hadji hajji cissy cissie pansy hermie quim shota santorum poon cumming enby";
/** What the list lacks. */
const MORE =
  "piss pissed pisser prick slut slutty slag dickhead cocksucker motherfucker motherfucking bollock nazi hitler pedo paedo nonce";

/** Letters no decomposition turns into a to z, by what they pass for: Latin, small capitals, Cyrillic, Greek; digits last. */
const LIKE = new Map(
  Object.entries({
    ...{ a: "ɑᴀаα4", b: "ʙвβ8", c: "ᴄсϲ", d: "đðᴅԁɖ", e: "ɛᴇеεє3", f: "ꜰƒ", g: "ɡɢց9", h: "ħʜнһ", i: "ıɪіι" },
    ...{ j: "ᴊјϳ", k: "ᴋкκ", l: "łʟӏ", m: "ᴍмμ", n: "ɴŋпηո", o: "øᴏоοσօ0", p: "ᴘрρ", q: "ԛ", r: "ʀ", s: "ꜱѕ5" },
    ...{ t: "ŧᴛтτ7", u: "ᴜυս", v: "ᴠѵν", w: "ᴡԝω", x: "хχ", y: "ʏуγү", z: "ᴢ", ae: "æ", oe: "œ", ss: "ß" },
  }).flatMap(([plain, looks]) => [...looks].map((look) => [look, plain] as const)),
);

const SPLIT = /[^\p{L}\p{N}\p{M}]+/u;
/**
 * A word in plain small letters. `1` stands for what reads as an i or an l: the digit, and a capital I after small letters.
 */
function fold(word: string): string {
  const plain = word.normalize("NFKD").replace(/[\p{M}\u200C]/gu, "");
  const mixed = /\p{Ll}/u.test(plain);
  return [...plain]
    .map((c, i) => {
      if (c === "I" && mixed && i > 0) return "1";
      const small = c.toLowerCase();
      return LIKE.get(small) ?? small;
    })
    .join("");
}
const alike = (folded: string): string => folded.replace(/[1i]/g, "l");

/** Names that look alike have one key: never shown, only compared. */
export const nameKey = (name: string): string =>
  alike(
    name
      .split(/[ '’-]+/u)
      .map(fold)
      .join(""),
  );

/** Folded words by what they look like. */
class Words {
  private readonly by = new Map<string, string[]>();
  constructor(words: Iterable<string>) {
    for (const word of words) this.by.set(alike(word), [...(this.by.get(alike(word)) ?? []), word]);
  }
  /** An l may pass for an i, but a plain i never for an l: Anaïs is a name. */
  has(folded: string): boolean {
    const same = this.by.get(alike(folded)) ?? [];
    return same.some((word) => [...word].every((c, i) => c !== "l" || folded[i] !== "i"));
  }
}

/** `*` says that the letter before it may repeat. An entry of several words is a phrase, compared with none between them. */
const entries = LISTED.flatMap((match) => match.replaceAll("*", "").split("|")).map((entry) =>
  entry.split(SPLIT).filter(Boolean).map(fold),
);
const passes = new Set(NAMES.split(" "));
const WORDS = new Words([
  ...entries.filter((e) => e.length === 1 && !passes.has(e[0] as string)).map(([word]) => word as string),
  ...MORE.split(" "),
]);
const PHRASES = new Words(entries.filter((e) => e.length > 1).map((e) => e.join("")));
const PHRASE_WORDS = Math.max(...entries.map((e) => e.length));

function refused(word: string): boolean {
  if (/^\p{N}*$/u.test(word)) return false;
  const bare = word.replace(/^\p{N}+|\p{N}+$/gu, "");
  return [word, bare].map(fold).some((w) => WORDS.has(w) || (w.endsWith("s") && WORDS.has(w.slice(0, -1))));
}

/** Whether `name` holds a word or a phrase of the list, however it is written. */
export function blocked(name: string): boolean {
  const parts = name.split(SPLIT).filter(Boolean);
  // A word cut by a hyphen or an apostrophe is that word; so are three letters or more that stand alone.
  const joined = name.split(/\s+/u).map((token) => token.replace(/['’-]/gu, ""));
  const spelled = [...name.matchAll(/(?<!\S)\S(?: \S){2,}(?!\S)/gu)].map(([run]) => run.replaceAll(" ", ""));
  if ([...parts, ...joined, ...spelled].some(refused)) return true;
  const folded = parts.map(fold);
  return folded.some((_, i) =>
    Array.from({ length: PHRASE_WORDS - 1 }, (_, more) => folded.slice(i, i + more + 2)).some(
      (words) => words.length > 1 && PHRASES.has(words.join("")),
    ),
  );
}
