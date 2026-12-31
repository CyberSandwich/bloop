// A child of a 24 px glyph: a bare path's `d`, or a tag with its attributes (core/icons.js). Apart from types.d.ts, which brings the whole client: the Library's tree draws icons, and
// tests that run beside the worker read the tree.
export type IconPart = string | [string, Record<string, string>];
