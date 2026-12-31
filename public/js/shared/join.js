// What a phone in the audience scans or types: the long link of the QR, or the join code (codes.js has what keeps it
// apart from a pairing code, CROWD-01, CROWD-02). Pure: shared by the browser and the Worker.
import { codeFrom, JOIN_FIRST } from "./codes.js";

/**
 * @param {string} raw
 * @returns {string | null} the join code in it, upper-cased, spaces and dashes removed
 */
export const joinCode = (raw) => codeFrom(raw, JOIN_FIRST);

/** A join link's tail: the crowd's ref, then its key, the case kept. @param {string} raw */
export const joinLink = (raw) => (/^[\w-]{31}[A-Za-z0-9]$/.test(raw) ? raw : null);

/** The path a join code or a link's tail opens. @param {string} code */
export const joinPath = (code) => `/j/${code}`;
