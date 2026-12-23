import { isConnectionError } from "../core/connectionError.js";
import { MimoApiError } from "./api.js";

export interface MimoFailure {
  /** connection: HoYoLAB never answered. other: it answered with an error. */
  kind: "connection" | "other" | "auth" | "uncertain";
  /** HoYoLAB retcode or HTTP status. */
  code?: number;
  /** When the next automatic run may start; absent when the subscription stopped. */
  retryAt?: number;
}

/** The cause of a failed run, or undefined when `reason` is not a failure. */
export function describeFailure(
  reason: string | undefined,
  error: unknown,
  retryAt: number
): MimoFailure | undefined {
  if (reason === "auth") return { kind: "auth" };
  if (reason === "uncertain") return { kind: "uncertain", retryAt };
  if (reason !== "redeemFailed") return undefined;
  const code = error instanceof MimoApiError ? error.code : undefined;
  const unreachable =
    error instanceof MimoApiError
      ? error.kind === "network" && (code === undefined || code >= 500)
      : isConnectionError(error);
  if (unreachable) return { kind: "connection", retryAt };
  return { kind: "other", ...(code === undefined ? {} : { code }), retryAt };
}

/** Results saved before the cause was recorded only have a reason. */
export function failureOf(result: {
  reason?: string;
  payload?: { failure?: MimoFailure };
}): MimoFailure | undefined {
  if (result.payload?.failure) return result.payload.failure;
  if (result.reason === "auth" || result.reason === "uncertain")
    return { kind: result.reason };
  return result.reason === "redeemFailed" ? { kind: "other" } : undefined;
}
