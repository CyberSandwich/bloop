// Types for the vendored qr.js, which exports only decodeQR (tools/vendor-qr.mjs).
/** The text of the first QR code in a picture of RGBA pixels; throws where it finds none. */
export function decodeQR(image: { width: number; height: number; data: Uint8ClampedArray }): string;
