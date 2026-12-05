export type FaultlineErrorCode = "refusal" | "max_tokens" | "timeout" | "invalid_output" | "api_error";

export class FaultlineError extends Error {
  code: FaultlineErrorCode;
  retryable: boolean;
  constructor(code: FaultlineErrorCode, message: string, retryable = false) {
    super(message);
    this.name = "FaultlineError";
    this.code = code;
    this.retryable = retryable;
  }
}
