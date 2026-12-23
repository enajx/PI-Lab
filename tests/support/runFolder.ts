import { execFileSync, spawnSync } from "node:child_process"
import { lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/**
 * One temp folder per test run. Every temp file and test app of the run goes in
 * it, so the end of the run can remove the folder and stop any process that
 * still uses it, whatever its name. A run that was killed cannot do that; the
 * next run does it instead. The folder name holds the runner's pid, so runs
 * that are still going are left alone.
 */

const NAME = /^plt-(\d+)-[A-Za-z0-9]{6}$/

/**
 * Where run folders go. The default temp folder of macOS is so long that socket
 * paths in a run folder would pass the system limit (104 bytes), so use /tmp.
 */
export function runFolderBase(): string {
  return tmpdir().startsWith("/var/folders/") ? "/tmp" : tmpdir()
}

/** Whether a process exists. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false
    if ((error as NodeJS.ErrnoException).code === "EPERM") return true
    throw error
  }
}

/** Sends a signal unless the process already ended. */
function signal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(pid, name)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error
  }
}

/** Processes that name the folder on their command line or have a file or their cwd in it. */
function processesUsing(folder: string): Map<number, string> {
  const paths = [...new Set([folder, realpathSync(folder)])]
  const commands = new Map<number, string>()
  const table = execFileSync("ps", ["-axww", "-o", "pid=,command="], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
  for (const line of table.split("\n")) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line)
    if (match) commands.set(Number(match[1]), match[2])
  }
  const using = new Set<number>()
  for (const [pid, command] of commands)
    if (paths.some((path) => command.includes(path))) using.add(pid)
  if (process.platform === "darwin") {
    // An Electron main process does not name its data folder, but has files open in it.
    // lsof exits 1 when it finds nothing.
    const files = spawnSync("lsof", ["-n", "-P", "-Fpn", "-u", String(process.getuid?.())], {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    })
    if (files.error) throw files.error
    let pid = 0
    for (const line of files.stdout.split("\n")) {
      if (line.startsWith("p")) pid = Number(line.slice(1))
      else if (paths.some((path) => line === `n${path}` || line.startsWith(`n${path}/`)))
        using.add(pid)
    }
  }
  using.delete(process.pid)
  return new Map([...using].map((pid) => [pid, commands.get(pid) ?? "(ended)"]))
}

/** Stops the folder's processes (SIGTERM, then SIGKILL after 5 seconds) and removes it. */
export async function finishRun(folder: string): Promise<void> {
  if (process.platform !== "win32") {
    let using = processesUsing(folder)
    if (using.size > 0) {
      // The run's own workers may be about to end by themselves.
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      using = processesUsing(folder)
    }
    for (const [pid, command] of using) {
      console.log(`[test cleanup] stopping pid ${pid}: ${command.slice(0, 160)}`)
      signal(pid, "SIGTERM")
    }
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline && [...using.keys()].some(alive))
      await new Promise((resolve) => setTimeout(resolve, 100))
    for (const pid of [...using.keys()].filter(alive)) {
      console.log(`[test cleanup] pid ${pid} ignored SIGTERM; sending SIGKILL`)
      signal(pid, "SIGKILL")
    }
  }
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

/** Cleans up after killed runs in `base`, then makes this run's folder there. */
export async function startRun(base: string): Promise<string> {
  for (const name of readdirSync(base)) {
    const pid = NAME.exec(name)?.[1]
    if (pid === undefined || alive(Number(pid))) continue
    // On a shared machine /tmp also holds other users' runs.
    const info = lstatSync(join(base, name), { throwIfNoEntry: false })
    if (!info?.isDirectory() || info.uid !== (process.getuid?.() ?? info.uid)) continue
    console.log(`[test cleanup] removing ${join(base, name)}, left by a killed test run`)
    await finishRun(join(base, name))
  }
  return mkdtempSync(join(base, `plt-${process.pid}-`))
}

/**
 * Global setup for Vitest and Playwright: test processes inherit the run's temp
 * folder. Returns the teardown.
 */
export default async function setup(): Promise<() => Promise<void>> {
  const folder = await startRun(runFolderBase())
  for (const name of ["TMPDIR", "TMP", "TEMP"]) process.env[name] = folder
  return () => finishRun(folder)
}
