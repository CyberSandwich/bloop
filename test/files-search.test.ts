// What the file manager's search finds and in what order, as literal ids: typos, plurals, the words people date a file
// by (holidays computed per year), and the ties. Pure; no page. Project `node`.
import { describe, expect, it } from "vitest";
import { dateWords, easter, rank } from "../public/js/library/search.js";
import { build } from "../public/js/library/tree.js";

const NOW = new Date(2026, 11, 2, 10, 40).getTime();
const HOUR = 3_600_000;

/** A library of these files: `[id, name, modified]`. */
type Row = [string, string, number];
const library = (rows: Row[]) =>
  build(
    {
      folders: [],
      trash: { files: [], folders: [] },
      files: rows.map(([id, name, updatedAt]) => ({
        id,
        name,
        ext: name.split(".").pop(),
        kind: "document",
        bytes: 1000,
        status: "ready",
        updatedAt,
        selected: false,
        disabled: false,
        derived: { state: "ready" },
      })),
    } as never,
    NOW,
  );
const find = (rows: Row[], query: string, pins: string[] = [], now = NOW) => rank(library(rows), query, now, pins);
const at = (y: number, m: number, d: number, h = 14) => new Date(y, m - 1, d, h, 0).getTime();

describe("which names a typed word finds", () => {
  const rows: Row[] = [
    ["start", "Lectures Notes.docx", NOW - 3 * HOUR],
    ["exact", "Lecture 4 - Markets.pptx", NOW - 5 * HOUR],
    ["other", "Budget 2027.xlsx", NOW - 2 * HOUR],
    ["inside", "Prelecture Reading.pdf", NOW - HOUR],
  ];

  it.each([
    ["a whole word over a start over inside a word", "lecture", ["exact", "start", "inside"]],
    ["one typo, newest first among equals", "lectre", ["start", "exact"]],
    ["accents and case", "LÉCTURE", ["exact", "start", "inside"]],
    ["letters in order from a word's start, in the name only", "mkts", ["exact"]],
    ["nothing", "zebra", []],
    ["a short word only as typed", "lx", []],
  ])("%s: %s", (_, query, ids) => {
    expect(find(rows, query)).toEqual(ids);
  });

  it("needs every typed word to match, the words together in order ranking highest", () => {
    const named: Row[] = [
      ["apart", "4 Markets Lecture.pptx", NOW - HOUR],
      ["together", "Lecture 4 - Markets.pptx", NOW - 9 * HOUR],
      ["wrong", "Lecture 5 - Trade.pptx", NOW - 2 * HOUR],
    ];
    expect(find(named, "lecture 4")).toEqual(["together", "apart"]);
  });

  it.each([
    ["4", ["four"]],
    ["5", ["five"]],
    ["2026", ["four", "five"]],
  ])("a number %s matches only as typed, never a file changed at that hour", (query, ids) => {
    const numbered: Row[] = [
      ["four", "Lecture 4.pdf", at(2026, 11, 20, 4)],
      ["five", "Lecture 5.pdf", at(2026, 11, 20, 4)],
    ];
    expect(find(numbered, query)).toEqual(ids);
  });

  it("lists equal matches newest modified first, not in library order", () => {
    const tied: Row[] = [
      ["old", "Plan.pdf", NOW - 9 * HOUR],
      ["new", "Plan.docx", NOW - HOUR],
    ];
    expect(find(tied, "plan")).toEqual(["new", "old"]);
  });
});

describe("what a type is called", () => {
  const rows: Row[] = [
    ["photo", "Holiday.jpg", NOW - HOUR],
    ["clip", "Interview.mov", NOW - 2 * HOUR],
    ["doc", "Essay.docx", NOW - 3 * HOUR],
    ["deck", "Seminar.pptx", NOW - 4 * HOUR],
  ];

  it.each([
    ["photo", ["photo"]],
    ["pics", ["photo"]],
    ["jpg", ["photo"]],
    ["vids", ["clip"]],
    ["slideshow", ["deck"]],
    ["essay", ["doc"]],
    ["doc", ["doc"]],
  ])("%s finds %j: an everyday name whole, as a start or as a plural, never loosely", (query, ids) => {
    expect(find(rows, query)).toEqual(ids);
  });

  it("finds a pinned item by 'pinned'", () => {
    expect(find(rows, "pinned", ["deck"])).toEqual(["deck"]);
  });
});

describe("the words a file is dated by", () => {
  it.each([
    [at(2026, 11, 10), "november"],
    [at(2026, 11, 9), "monday"],
    [at(2026, 11, 15), "weekend"],
    [at(2026, 11, 10), "autumn"],
    [at(2026, 11, 10), "fall"],
    [at(2026, 11, 10, 9), "morning"],
    [at(2026, 11, 10, 15), "afternoon"],
    [at(2026, 11, 10, 19), "evening"],
    [at(2026, 11, 10, 23), "night"],
    [at(2026, 12, 1), "thismonth"],
    [at(2026, 11, 25), "lastmonth"],
    [at(2026, 11, 30), "thisweek"],
    [at(2026, 11, 23), "lastweek"],
    [at(2026, 3, 5), "thisyear"],
    [at(2025, 3, 5), "lastyear"],
    [at(2026, 11, 28), "recent"],
    [at(2026, 11, 28), "recently"],
  ])("%s carries %s", (ms, word) => {
    expect(dateWords(ms, NOW)).toContain(word);
  });

  it.each([
    [at(2026, 10, 25), "thisweek"],
    [at(2026, 11, 1), "thisweek"],
    [at(2026, 11, 10), "recent"],
    [at(2025, 3, 5), "thisyear"],
  ])("%s does not carry %s", (ms, word) => {
    expect(dateWords(ms, NOW)).not.toContain(word);
  });

  it("finds a file by its date words, a two-word term whole or, where the file lacks it, as words", () => {
    const rows: Row[] = [
      ["thisMonth", "Report.pdf", at(2026, 12, 1)],
      ["lastMonth", "Summary.pdf", at(2026, 11, 20)],
      ["party", "New Year Party.pdf", at(2025, 5, 5)],
      ["summerFile", "Beach.pdf", at(2026, 7, 4)],
    ];
    expect(find(rows, "this month")).toEqual(["thisMonth"]);
    expect(find(rows, "last month")).toEqual(["lastMonth"]);
    expect(find(rows, "new year")).toEqual(["party"]);
    // A date word is never forgiven a typo ("summary" is a name, not the season); a name is, so "summer" finds both.
    expect(find(rows, "summer")).toEqual(["summerFile", "lastMonth"]);
    expect(find(rows, "summary")).toEqual(["lastMonth"]);
  });
});

describe("holidays, computed for each year", () => {
  /** The ids a holiday word finds among files modified on `days` of `year`, as "month-day". */
  const found = (query: string, year: number, days: [number, number][]) =>
    find(
      days.map(([m, d]): Row => [`${m}-${d}`, `${m}-${d}.pdf`, at(year, m, d)]),
      query,
      [],
      at(2027, 12, 1),
    ).sort();

  it.each([
    [
      "christmas",
      2026,
      [
        [12, 17],
        [12, 18],
        [12, 25],
        [12, 31],
        [11, 25],
      ],
      ["12-18", "12-25", "12-31"],
    ],
    [
      "xmas",
      2025,
      [
        [12, 24],
        [12, 25],
        [1, 25],
      ],
      ["12-24", "12-25"],
    ],
    [
      "new year",
      2025,
      [
        [12, 30],
        [12, 31],
      ],
      ["12-31"],
    ],
    [
      "new year",
      2026,
      [
        [1, 1],
        [1, 2],
        [1, 3],
      ],
      ["1-1", "1-2"],
    ],
    [
      "halloween",
      2025,
      [
        [10, 30],
        [10, 31],
        [11, 1],
      ],
      ["10-31"],
    ],
    [
      "valentine",
      2026,
      [
        [2, 13],
        [2, 14],
      ],
      ["2-14"],
    ],
    [
      "valentines",
      2026,
      [
        [2, 14],
        [2, 15],
      ],
      ["2-14"],
    ],
  ] as [string, number, [number, number][], string[]][])("%s in %s finds %j", (query, year, days, ids) => {
    expect(found(query, year, days)).toEqual(ids);
  });

  // Good Friday to Easter Monday.
  it.each([
    [
      2024,
      [
        [3, 28],
        [3, 29],
        [3, 30],
        [3, 31],
        [4, 1],
        [4, 2],
      ],
      ["3-29", "3-30", "3-31", "4-1"],
    ],
    [
      2025,
      [
        [4, 17],
        [4, 18],
        [4, 20],
        [4, 21],
        [4, 22],
      ],
      ["4-18", "4-20", "4-21"],
    ],
    [
      2026,
      [
        [4, 2],
        [4, 3],
        [4, 5],
        [4, 6],
        [4, 7],
      ],
      ["4-3", "4-5", "4-6"],
    ],
    [
      2027,
      [
        [3, 25],
        [3, 26],
        [3, 28],
        [3, 29],
        [3, 30],
      ],
      ["3-26", "3-28", "3-29"],
    ],
  ] as [number, [number, number][], string[]][])("easter %s finds %j", (year, days, ids) => {
    expect(found("easter", year, days)).toEqual(ids);
  });

  it.each([
    [2024, 3, 31],
    [2025, 4, 20],
    [2026, 4, 5],
    [2027, 3, 28],
    [2038, 4, 25],
  ])("Easter Sunday %s is month %s day %s", (year, month, day) => {
    expect(easter(year)).toEqual([month - 1, day]);
  });

  // The fourth Thursday of November (US).
  it.each([
    [
      2025,
      [
        [11, 27],
        [11, 20],
        [11, 28],
      ],
      ["11-27"],
    ],
    [
      2026,
      [
        [11, 26],
        [11, 19],
        [11, 25],
      ],
      ["11-26"],
    ],
    [
      2027,
      [
        [11, 25],
        [11, 18],
        [11, 26],
      ],
      ["11-25"],
    ],
  ] as [number, [number, number][], string[]][])("thanksgiving %s finds %j", (year, days, ids) => {
    expect(found("thanksgiving", year, days)).toEqual(ids);
  });
});
