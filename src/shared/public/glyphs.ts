// The glyphs of the visitor's pages (render.ts).
import type { Sign } from "./manifest.ts";

/** A glyph's child elements, as the pages' icon sets hold them (public/js/core/icons.js): a path's `d`, or a tag with its attributes. */
export type Glyph = readonly (string | readonly [string, Readonly<Record<string, string>>])[];

/** Lucide (ISC), as published. The pages' own sets are typed for a browser, which a Worker's code can't import. */
export const GLYPHS = {
  link: [
    "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71",
    "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71",
  ],
  back: ["m12 19-7-7 7-7", "M19 12H5"],
  previous: ["m15 18-6-6 6-6"],
  next: ["m9 18 6-6-6-6"],
  clock: [["circle", { cx: "12", cy: "12", r: "10" }], "M12 6v6l4 2"],
  hourglass: [
    "M5 22h14",
    "M5 2h14",
    "M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22",
    "M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2",
  ],
  gone: [
    "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z",
    "M14 2v5a1 1 0 0 0 1 1h5",
    "m14.5 12.5-5 5",
    "m9.5 12.5 5 5",
  ],
} satisfies Record<string, Glyph>;

/** The signs of the well-known sites (manifest.ts `signOf`), drawn for bloop on Lucide's grid: one line weight and one ink
 * for all, never a site's own artwork. */
export const SIGN_GLYPHS: Record<Sign, Glyph> = {
  youtube: [["rect", { x: "2", y: "5", width: "20", height: "14", rx: "4" }], "m10 15 5-3-5-3z"],
  vimeo: [
    "M3 8.5C5 6.7 6.500 5.500 7.600 5.500c3.400 0 2.400 9 4.200 9 1.400 0 3.200-3 3.200-4.600 0-1-.8-1.400-2-1 .8-2.700 2.500-4 4.700-3.900 4.800.2 2.400 7.600-1.400 11.700C13.700 19.500 11.900 20 10.300 20 6.700 20 6.900 10 5.300 9.500c-.4-.1-.9.200-1.300.5z",
  ],
  spotify: [
    ["circle", { cx: "12", cy: "12", r: "10" }],
    "M7 9.500c3.500-1 7-.7 10 .8",
    "M7.500 13c3-.8 5.700-.5 8.200.700",
    "M8 16.200c2.300-.5 4.300-.3 6.200.6",
  ],
  instagram: [
    ["rect", { x: "2", y: "2", width: "20", height: "20", rx: "5" }],
    ["circle", { cx: "12", cy: "12", r: "4" }],
    "M17.5 6.5h.01",
  ],
  tiktok: ["M9 12a4 4 0 1 0 4 4V3a6 6 0 0 0 6 6"],
  facebook: ["M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z"],
  x: ["m4 4 11.700 16H20L8.300 4z", "m4 20 6.800-7.200", "M13.200 10.800 19.500 4"],
  bluesky: [
    "M12 11C10.900 8.700 7.900 5.400 5.100 4.300 2.700 3.400 2 4.600 2 6.300c0 1 .6 5.300 1 6.100.9 1.900 3.200 2.400 5.200 2.100-3 .5-4.600 1.900-2.600 4 3 3 5-.1 6.400-2.700 1.400 2.600 3.200 5.700 6.300 2.700 2.200-2.100.7-3.500-2.500-4 2 .3 4.300-.2 5.200-2.100.4-.8 1-5.100 1-6.100 0-1.700-.7-2.900-3.100-2C16.100 5.400 13.100 8.700 12 11z",
  ],
  linkedin: [
    "M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-4 0v7h-4v-7a6 6 0 0 1 6-6z",
    ["rect", { x: "2", y: "9", width: "4", height: "12", rx: "0" }],
    ["circle", { cx: "4", cy: "4", r: "2" }],
  ],
  github: [
    "M15 22v-4a4.8 4.8 0 0 0-1-3.500c3 0 6-2 6-5.500.08-1.250-.27-2.480-1-3.500.28-1.150.28-2.350 0-3.500 0 0-1 0-3 1.500-2.640-.5-5.360-.5-8 0C6 2 5 2 5 2c-.3 1.150-.3 2.350 0 3.500A5.403 5.403 0 0 0 4 9c0 3.500 3 5.500 6 5.500-.39.49-.68 1.050-.85 1.650-.17.6-.22 1.230-.15 1.850v4",
    "M9 18c-4.510 2-5-2-7-2",
  ],
  orcid: [
    ["circle", { cx: "12", cy: "12", r: "10" }],
    "M8 10.500V16",
    "M8 7.500h.01",
    "M11.500 8v8h1.500a4 4 0 0 0 0-8z",
  ],
  scholar: [
    "M21.42 10.922a1 1 0 0 0-.019-1.838L12.830 5.180a2 2 0 0 0-1.660 0L2.600 9.080a1 1 0 0 0 0 1.832l8.570 3.908a2 2 0 0 0 1.660 0z",
    "M22 10v6",
    "M6 12.500V16a6 3 0 0 0 12 0v-3.500",
  ],
  wikipedia: ["M2 6h4", "m4 6 5 12 4-9", "M9.500 6h4", "m11.500 6 4.500 12 4.500-12", "M18.500 6H22"],
};
