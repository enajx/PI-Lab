import { JSON_SCHEMA, load } from "js-yaml"
import type { Row } from "./metrics"

const SENSITIVE =
  /(?:password|passwd|authorization|cookie|credential|private[_-]?key|api[_-]?key|secret|(?:^|[.\-_])token(?:$|[.\-_]))/i
const MAX_CONFIG_KEYS = 256

/** Parse a settings document without custom YAML constructors. */
export function configDocument(text: string): Row {
  const data = load(text, { schema: JSON_SCHEMA })
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new Error("Expected a configuration object")
  return data as Row
}

/** Keep parameter names stable for comparisons, without expanding aliases or credentials. */
export function addConfig(out: Record<string, string>, data: unknown): void {
  const seen = new Set<object>()
  let remaining = MAX_CONFIG_KEYS - Object.keys(out).length
  let visits = 1024
  function visit(value: unknown, path: string, depth: number): void {
    if (remaining <= 0 || --visits < 0 || depth > 8 || path.length > 256 || SENSITIVE.test(path))
      return
    if (value !== null && typeof value === "object") {
      if (seen.has(value)) return
      seen.add(value)
      if (Array.isArray(value)) {
        if (
          value.length > 64 ||
          value.some((item) => typeof item === "object" || String(item).length > 128)
        )
          return
        value = JSON.stringify(value)
      } else {
        for (const [k, v] of Object.entries(value)) {
          if (remaining <= 0 || visits <= 0) break
          if (k === "__proto__" || k === "constructor" || k === "prototype" || k === "env") continue
          visit(v, path ? `${path}.${k}` : k, depth + 1)
        }
        return
      }
    }
    if (!path || value == null || String(value).length > 2048) return
    out[path] = String(value)
    remaining--
  }
  visit(data, "", 0)
}

/** Return a recorded nonnegative step or total, including an initial step of zero. */
export function progressValue(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) continue
    const n = Number(value)
    if (Number.isSafeInteger(n) && n >= 0) return n
  }
  return undefined
}
