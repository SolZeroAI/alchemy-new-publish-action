import type { JsonValue } from "./record.ts"
import { isRecord, isString } from "./record.ts"

/**
 * Conditions the Cloudflare worker bundler passes to rolldown, plus `import`
 * because the generated Worker entry uses `import`.
 * `@alchemy.run/cloudflare-runtime` sets
 * `["workerd", "worker", "module", "browser"]` and adds `"production"`.
 * Export keys are tested in the order the package.json writes them.
 * The first key that is in this list, or `default`, wins. A later key is not a fallback.
 */
export const WORKER_EXPORT_CONDITIONS = [
  "workerd",
  "worker",
  "module",
  "browser",
  "production",
  "import",
]

const WORKER_CONDITION_SET = new Set<string>(WORKER_EXPORT_CONDITIONS)

export type WorkerExportTarget =
  | { readonly status: "path"; readonly relativePath: string }
  | { readonly status: "blocked" }
  | { readonly status: "unmapped" }

/**
 * The file a worker bundle loads for `subpath` (`.` or `./Bridge`).
 * `blocked` means the map names the subpath and then rejects it.
 * `unmapped` means this map has no key for the subpath.
 */
export function workerExportTarget(
  exportsField: JsonValue | undefined,
  subpath: string,
): WorkerExportTarget {
  if (isString(exportsField)) {
    if (subpath !== ".") return { status: "unmapped" }

    return { status: "path", relativePath: exportsField }
  }

  if (!isRecord(exportsField)) return { status: "unmapped" }
  const exact = Object.hasOwn(exportsField, subpath) ? exportsField[subpath] : undefined

  if (exact !== undefined) return pickConditional(exact, undefined)
  const pattern = longestPattern(exportsField, subpath)

  if (!pattern) return { status: "unmapped" }

  return pickConditional(pattern.value, pattern.star)
}

function longestPattern(
  map: { readonly [key: string]: JsonValue },
  subpath: string,
): { value: JsonValue; star: string } | undefined {
  let best: { value: JsonValue; star: string; prefix: number } | undefined

  for (const [pattern, value] of Object.entries(map)) {
    if (!pattern.endsWith("*")) continue
    const prefix = pattern.slice(0, -1)

    if (!subpath.startsWith(prefix)) continue

    if (best && prefix.length <= best.prefix) continue
    best = { value, star: subpath.slice(prefix.length), prefix: prefix.length }
  }

  if (!best) return undefined

  return { value: best.value, star: best.star }
}

function pickConditional(
  value: JsonValue | undefined,
  star: string | undefined,
): WorkerExportTarget {
  if (value === undefined) return { status: "unmapped" }

  if (value === null) return { status: "blocked" }

  if (isString(value)) {
    return { status: "path", relativePath: star === undefined ? value : value.replace("*", star) }
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const picked = pickConditional(item, star)

      if (picked.status === "path") return picked
    }

    return { status: "blocked" }
  }

  if (!isRecord(value)) return { status: "blocked" }

  for (const key of Object.keys(value)) {
    if (key !== "default" && !WORKER_CONDITION_SET.has(key)) continue

    return pickConditional(value[key], star)
  }

  return { status: "blocked" }
}
