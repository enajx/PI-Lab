import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test } from "vitest"
import {
  readTasksWindowBounds,
  saveTasksWindowBounds,
  TASKS_WINDOW_BOUNDS_FILE,
  visibleTasksWindowBounds,
} from "./tasksWindowBounds"

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  dirs.length = 0
})

async function profileDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pi-lab-tasks-window-"))
  dirs.push(dir)
  return dir
}

const mac = { x: 0, y: 25, width: 1440, height: 875 }
const ipad = { x: 1440, y: 0, width: 1366, height: 1024 }

describe("Tasks window bounds", () => {
  test("saved bounds come back after a save", async () => {
    const dir = await profileDir()
    expect(readTasksWindowBounds(dir)).toBeNull()
    saveTasksWindowBounds(dir, { x: 1500, y: 40, width: 1200, height: 900 })
    expect(readTasksWindowBounds(dir)).toEqual({ x: 1500, y: 40, width: 1200, height: 900 })
  })

  test("a file with the wrong shape is reported, not used", async () => {
    const dir = await profileDir()
    await writeFile(join(dir, TASKS_WINDOW_BOUNDS_FILE), JSON.stringify({ x: "left" }))
    expect(() => readTasksWindowBounds(dir)).toThrow(/Tasks window position/)
  })

  test("bounds on a connected screen are kept, also on a second screen", () => {
    const onIpad = { x: 1500, y: 40, width: 1200, height: 900 }
    expect(visibleTasksWindowBounds(onIpad, [mac, ipad])).toEqual(onIpad)
  })

  test("bounds on a screen that is no longer connected are dropped", () => {
    const onIpad = { x: 1500, y: 40, width: 1200, height: 900 }
    expect(visibleTasksWindowBounds(onIpad, [mac])).toBeNull()
  })

  test("a window that only shows a sliver on a screen is dropped", () => {
    const sliver = { x: 1400, y: 40, width: 1200, height: 900 }
    expect(visibleTasksWindowBounds(sliver, [mac])).toBeNull()
  })
})
