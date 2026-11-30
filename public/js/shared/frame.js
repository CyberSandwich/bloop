// The WebSocket frame envelope, one owner for the Worker (src/worker/frames.ts, do/screen.ts, do/sockets.ts) and the
// pages (core/channel.js). Every frame is {v, t, ...}; a frame over MAX_FRAME_BYTES is dropped.
export const FRAME_VERSION = 1;
export const MAX_FRAME_BYTES = 4096;

/** @param {Record<string, unknown>} body the frame's `t` and its fields @returns {string} */
export const encodeFrame = (body) => JSON.stringify({ v: FRAME_VERSION, ...body });
