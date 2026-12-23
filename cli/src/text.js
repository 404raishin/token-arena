// Text from the server ends up in a terminal: no control characters (escape
// sequences, line breaks), no invisible or text-turning ones, no endless lines.
export const clean = (s) => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').slice(0, 200);
