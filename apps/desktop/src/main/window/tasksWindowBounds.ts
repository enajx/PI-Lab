import { randomUUID } from "node:crypto"
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/** Where the Tasks window's last position and size are kept, in the app's data folder. */
export const TASKS_WINDOW_BOUNDS_FILE = "tasks-window.json"

/** A window's position and size in screen points. */
export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

/** How much of the window must be on one screen for the saved place to count as visible. */
const MIN_VISIBLE_WIDTH = 200
const MIN_VISIBLE_HEIGHT = 100

function isBounds(value: unknown): value is WindowBounds {
  if (typeof value !== "object" || value === null) return false
  const record = value as Record<string, unknown>
  return ["x", "y", "width", "height"].every((key) => Number.isFinite(record[key]))
}

/** The saved Tasks window bounds, or null when none were saved yet. Throws on a broken file. */
export function readTasksWindowBounds(userDataPath: string): WindowBounds | null {
  const path = join(userDataPath, TASKS_WINDOW_BOUNDS_FILE)
  if (!existsSync(path)) return null
  const value: unknown = JSON.parse(readFileSync(path, "utf8"))
  if (!isBounds(value)) throw new Error(`The saved Tasks window position in ${path} is not valid`)
  return { x: value.x, y: value.y, width: value.width, height: value.height }
}

/** Save the Tasks window bounds (written to a temporary file, then renamed). */
export function saveTasksWindowBounds(userDataPath: string, bounds: WindowBounds): void {
  const path = join(userDataPath, TASKS_WINDOW_BOUNDS_FILE)
  const temporary = `${path}.${randomUUID()}.tmp`
  writeFileSync(temporary, `${JSON.stringify(bounds)}\n`, { mode: 0o600 })
  renameSync(temporary, path)
}

/**
 * The saved bounds when enough of the window lies on one connected screen's work
 * area to see and move it, else null (the window then opens at the default place).
 * Covers a Sidecar iPad that is no longer connected.
 */
export function visibleTasksWindowBounds(
  saved: WindowBounds,
  workAreas: WindowBounds[],
): WindowBounds | null {
  const visible = workAreas.some((area) => {
    const width = Math.min(saved.x + saved.width, area.x + area.width) - Math.max(saved.x, area.x)
    const height =
      Math.min(saved.y + saved.height, area.y + area.height) - Math.max(saved.y, area.y)
    return width >= MIN_VISIBLE_WIDTH && height >= MIN_VISIBLE_HEIGHT
  })
  return visible ? saved : null
}
