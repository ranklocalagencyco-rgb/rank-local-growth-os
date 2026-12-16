/** Preserve recovery guidance without returning provider messages or account details. */
export function authUnavailable(error: { status?: number; name?: string }): boolean {
  return error.name === "AuthRetryableFetchError" || error.status === 0 || error.status === 429 || (error.status ?? 0) >= 500;
}
