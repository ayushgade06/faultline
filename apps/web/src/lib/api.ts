export type ApiErrorCode =
  | "unauthorized" | "invalid_request" | "not_found" | "rate_limited" | "budget_exhausted" | "payload_too_large" | "internal";

/** plan §17.2 error shape: {error:{code,message}} */
export const apiError = (status: number, code: ApiErrorCode, message: string) =>
  Response.json({ error: { code, message } }, { status, headers: { "cache-control": "no-store" } });
