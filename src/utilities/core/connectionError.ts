const CODES = new Set([
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET"
]);
const MESSAGE =
  /timed out|timeout|ETIMEDOUT|ECONNRE|ECONNABORTED|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|self[- ]signed certificate|connection closed|response aborted/i;

/**
 * True when HoYoLAB never answered (timeout, DNS, reset, a block page's certificate).
 * Such an error says nothing about the account, so users must not be told to log in again.
 * A numeric code means HoYoLAB did answer.
 */
export function isConnectionError(error: unknown): boolean {
  let current: any = error;
  for (let depth = 0; current && depth < 4; depth++) {
    if (typeof current === "string") return MESSAGE.test(current);
    const code = current.code ?? current.retcode;
    if (typeof code === "number") return false;
    if (CODES.has(code) || MESSAGE.test(String(current.message ?? "")))
      return true;
    current = current.cause;
  }
  return false;
}

/** Embed description for a failed HoYoLAB query. */
export function describeError(error: any, tr: (key: string) => string): string {
  return isConnectionError(error)
    ? tr("ConnectionFailedDesc")
    : `\`${String(error?.message || error)}\``;
}
