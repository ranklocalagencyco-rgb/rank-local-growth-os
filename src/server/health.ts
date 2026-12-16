/** Public liveness only. No configuration, provider state or user context. */
export function getHealthStatus() {
  return { status: "ok" as const };
}
