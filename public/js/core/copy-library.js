// The storage bar's share.

/** The bar's share: used plus reserved, so a failed upload never moves it backward. @param {{used: number, reserved: number, limit: number}} q */
export const quotaShare = (q) => (q.limit > 0 ? (q.used + q.reserved) / q.limit : 1);
