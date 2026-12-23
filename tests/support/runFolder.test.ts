import { type ChildProcess, spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test } from "vitest"
import { finishRun, startRun } from "./runFolder"

let base: string
const started: number[] = []

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "run-folder-"))
})

afterEach(() => {
  for (const pid of started.splice(0)) if (alive(pid)) process.kill(pid, "SIGKILL")
  rmSync(base, { recursive: true, force: true })
})

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** A detached process, like the pty-daemon and the server, that outlives its starter. */
function detached(args: string[], cwd: string): number {
  const child: ChildProcess = spawn(process.execPath, args, {
    cwd,
    detached: true,
    stdio: "ignore",
  })
  child.unref()
  if (child.pid === undefined) throw new Error("the test process did not start")
  started.push(child.pid)
  return child.pid
}

const WAIT = "setInterval(() => {}, 1000)"

/** The pid of a process that has already ended. */
async function endedPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""])
  await new Promise((done) => child.once("exit", done))
  return child.pid as number
}

test.skipIf(process.platform === "win32")(
  "a finished run leaves no folder and no process that names it or works in it",
  async () => {
    const folder = await startRun(base)
    mkdirSync(join(folder, "any-name"))
    const named = detached(["-e", WAIT, join(folder, "any-name", "daemon.sock")], "/")
    const inside = detached(["-e", WAIT], join(folder, "any-name"))
    const other = detached(["-e", WAIT], base)
    await finishRun(folder)
    await expect.poll(() => [alive(named), alive(inside)]).toEqual([false, false])
    expect(alive(other)).toBe(true)
    expect(existsSync(folder)).toBe(false)
  },
)

test.skipIf(process.platform === "win32")(
  "a new run cleans up after a killed run and leaves a live run alone",
  async () => {
    const live = await startRun(base)
    const killed = join(base, `plt-${await endedPid()}-Ab12Cd`)
    const unrelated = join(base, "plt-notes")
    mkdirSync(killed)
    mkdirSync(unrelated)
    const orphan = detached(["-e", WAIT, join(killed, "data")], "/")
    const busy = detached(["-e", WAIT, join(live, "data")], "/")
    const next = await startRun(base)
    await expect.poll(() => alive(orphan)).toBe(false)
    expect(alive(busy)).toBe(true)
    expect(
      readdirSync(base)
        .map((name) => join(base, name))
        .sort(),
    ).toEqual([live, next, unrelated].sort())
  },
)

test("this run keeps its temp files in its own folder", () => {
  expect(tmpdir()).toMatch(/plt-\d+-[A-Za-z0-9]{6}$/)
})
