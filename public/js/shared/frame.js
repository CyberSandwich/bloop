// The WebSocket frame envelope, one owner for the Worker (src/worker/do, src/shared/contract) and the pages
// (core/channel.js, core/health.js). Every frame is {v, t, ...}; a frame over MAX_FRAME_BYTES is dropped.
export const FRAME_VERSION = 1;
export const MAX_FRAME_BYTES = 4096;

/** @param {Record<string, unknown>} body the frame's `t` and its fields @returns {string} */
export const encodeFrame = (body) => JSON.stringify({ v: FRAME_VERSION, ...body });

/** The Worker's auto-answer matches a ping byte for byte: another spelling wakes the object each time. */
export const PING = /* @__PURE__ */ encodeFrame({ t: "ping" });
export const PONG = /* @__PURE__ */ encodeFrame({ t: "pong" });
