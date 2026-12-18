import { createHash } from "node:crypto";

export type ModelRequest = {
  workflow: string;
  input: unknown;
  schemaName: string;
};

export type ModelResponse<T> = {
  output: T;
  provider: string;
  model: string;
  inputHash: string;
};

export interface ModelRouter {
  complete<T>(request: ModelRequest): Promise<ModelResponse<T>>;
}

export class NoopModelRouter implements ModelRouter {
  async complete<T>(request: ModelRequest): Promise<ModelResponse<T>> {
    return {
      output: {} as T,
      provider: "none",
      model: "disabled",
      inputHash: stableInputHash(request.input),
    };
  }
}

// Canonicalise nested JSON at every level. A replacer key list would silently
// discard any nested evidence field absent from the top-level object.
export function stableInputHash(input: unknown): string {
  const ancestors = new Set<object>();
  function canonical(value: unknown): string {
    if (value === null || typeof value === "boolean" || typeof value === "string"
      || (typeof value === "number" && Number.isFinite(value))) return JSON.stringify(value);
    if (!value || typeof value !== "object" || ancestors.has(value)) throw new TypeError("Expected acyclic JSON");
    ancestors.add(value);
    try {
      if (Array.isArray(value)) return "[" + Array.from(value, canonical).join(",") + "]";
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) throw new TypeError("Expected a JSON object");
      const row = value as Record<string, unknown>;
      return "{" + Object.keys(row).sort().map((key) => JSON.stringify(key) + ":" + canonical(row[key])).join(",") + "}";
    } finally {
      ancestors.delete(value);
    }
  }
  return createHash("sha256").update(canonical(input)).digest("hex");
}
