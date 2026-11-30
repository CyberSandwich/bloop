// The one owner of time and byte units, for the Worker and the pages (tools/gate.mjs `literals` fails a copy).
export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

export const KIB = 1024;
export const MIB = KIB * KIB;
export const GIB = KIB * MIB;
