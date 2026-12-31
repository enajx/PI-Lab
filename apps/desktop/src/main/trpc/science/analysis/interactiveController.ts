import { type ChildProcess, spawn, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createReadStream } from "node:fs"
import { realpath, stat } from "node:fs/promises"
import { basename, dirname, extname, relative, sep } from "node:path"
import { Readable } from "node:stream"
import { firstFreePortInRange } from "@pi-lab/port-scanner"
import { isTestMode } from "../../../runtime/env"
import { projectRootOf } from "../../files/privateRepo"
import {
  type AnalysisInteractivePort,
  type AnalysisInteractiveResult,
  buildMarimoLaunch,
  type OpenReportInput,
  releaseLeaseIfCurrent,
  removeIfCurrent,
  resolveReportAsset,
  type StartMarimoInput,
} from "./interactive"
import { parseRange, REPORT_SCHEME } from "./mediaGrants"

const MARIMO_HOST = "127.0.0.1"
const START_TIMEOUT_MS = 15_000
const START_POLL_MS = 100
const STOP_GRACE_MS = 1_500
const STDERR_LIMIT = 16 * 1024

/** Content types of files a report page loads. Anything else is served as binary. */
const REPORT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
}

interface ReportGrant {
  ownerId: string
  root: string
  /** The opened page's real path. */
  page: string
  hiddenFilesAllowed: () => boolean
  /** Hidden files the page was refused. */
  refused: Set<string>
}

/** Whether a file, or a folder it is in below `root`, is hidden (`.env`, `.git/config`). */
function isHiddenBelow(root: string, path: string): boolean {
  return relative(root, path)
    .split(sep)
    .some((part) => part.startsWith("."))
}

interface ManagedMarimo {
  ownerId: string
  generation: number
  child: ChildProcess
  exited: Promise<void>
  stderr: string
  ended: boolean
}

/**
 * Electron-free implementation of the interactive Analysis boundary. Report grants
 * are scoped to the selected report directory; marimo binds to loopback and is
 * launched in its own process group so route/app cleanup can reap descendants.
 * The `pi-lab-report://` protocol itself is registered by the caller, which
 * forwards each request to {@link AnalysisInteractiveController.handleReportRequest}.
 */
export class AnalysisInteractiveController implements AnalysisInteractivePort {
  readonly #reportGrants = new Map<string, ReportGrant>()
  readonly #reportTokenByOwner = new Map<string, string>()
  readonly #marimoByOwner = new Map<string, ManagedMarimo>()
  readonly #generationByOwner = new Map<string, number>()
  readonly #leaseByOwner = new Map<string, string>()

  async begin(ownerId: string, leaseId: string): Promise<number> {
    const generation = this.#nextGeneration(ownerId)
    this.#leaseByOwner.set(ownerId, leaseId)
    await this.#release(ownerId)
    return generation
  }

  async openReport(input: OpenReportInput): Promise<AnalysisInteractiveResult> {
    this.#assertCurrent(input.ownerId, input.generation)
    const reportPath = await realpath(input.absPath)
    const repoPath = await realpath(input.repoPath)
    if (!projectRootOf(repoPath, reportPath))
      throw new Error("Interactive report must be inside the project")
    if (!(await stat(reportPath)).isFile()) throw new Error("Interactive report must be a file")
    const root = await realpath(dirname(reportPath))
    this.#assertCurrent(input.ownerId, input.generation)
    const token = randomUUID()
    this.#reportGrants.set(token, {
      ownerId: input.ownerId,
      root,
      page: reportPath,
      hiddenFilesAllowed: input.hiddenFilesAllowed,
      refused: new Set(),
    })
    this.#reportTokenByOwner.set(input.ownerId, token)
    const entry = encodeURIComponent(basename(reportPath))
    return { type: "html", url: `${REPORT_SCHEME}://${token}/${entry}` }
  }

  refusedFiles(ownerId: string): string[] {
    const grant = this.#reportGrants.get(this.#reportTokenByOwner.get(ownerId) ?? "")
    return grant ? [...grant.refused] : []
  }

  async startMarimo(input: StartMarimoInput): Promise<AnalysisInteractiveResult> {
    this.#assertCurrent(input.ownerId, input.generation)
    const generation = input.generation
    const port = await firstFreePortInRange(input.portRange, MARIMO_HOST)
    if (port === undefined) {
      throw new Error(
        `No free port is available in ${input.portRange.start}–${input.portRange.end}`,
      )
    }
    this.#assertCurrent(input.ownerId, generation)

    const launch = this.#marimoLaunch(input, port)
    const child = spawn(launch.command, launch.args, {
      cwd: input.cwd,
      env: launch.env,
      detached: process.platform !== "win32",
      shell: false,
      stdio: ["ignore", "ignore", "pipe"],
    })
    let resolveExited: () => void = () => {}
    const exited = new Promise<void>((resolveExit) => {
      resolveExited = resolveExit
    })
    let managed: ManagedMarimo
    managed = {
      ownerId: input.ownerId,
      generation,
      child,
      exited,
      stderr: "",
      ended: false,
    }
    child.once("exit", () => {
      managed.ended = true
      resolveExited()
    })
    child.once("error", (error) => {
      managed.stderr = error.message
      managed.ended = true
      resolveExited()
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      managed.stderr = `${managed.stderr}${chunk.toString("utf8")}`.slice(-STDERR_LIMIT)
    })
    this.#marimoByOwner.set(input.ownerId, managed)

    const url = `http://${MARIMO_HOST}:${port}/`
    const ready = await this.#waitUntilReady(managed, url)
    if (!ready) {
      removeIfCurrent(this.#marimoByOwner, input.ownerId, managed)
      await terminateTree(managed)
      const detail = managed.stderr.trim()
      throw new Error(detail || "marimo exited before its notebook was ready")
    }
    if (this.#generationByOwner.get(input.ownerId) !== generation) {
      await terminateTree(managed)
      throw new Error("The marimo preview was closed while it was starting")
    }
    return { type: "marimo", url, runtime: input.runtime.displayName }
  }

  async close(ownerId: string, leaseId: string): Promise<void> {
    if (!releaseLeaseIfCurrent(this.#leaseByOwner, ownerId, leaseId)) return
    this.#nextGeneration(ownerId)
    await this.#release(ownerId)
  }

  /**
   * Release every preview lease: the desktop page that showed them reloaded,
   * closed or lost its renderer. Agents and routines are not touched.
   */
  async closeAll(): Promise<void> {
    const owners = new Set([...this.#leaseByOwner.keys(), ...this.#marimoByOwner.keys()])
    this.#leaseByOwner.clear()
    for (const ownerId of owners) this.#nextGeneration(ownerId)
    await Promise.all([...owners].map((ownerId) => this.#release(ownerId)))
  }

  async #release(ownerId: string): Promise<void> {
    const token = this.#reportTokenByOwner.get(ownerId)
    if (token) {
      this.#reportTokenByOwner.delete(ownerId)
      this.#reportGrants.delete(token)
    }
    const managed = this.#marimoByOwner.get(ownerId)
    if (!managed) return
    this.#marimoByOwner.delete(ownerId)
    await terminateTree(managed)
  }

  dispose(): void {
    this.#reportGrants.clear()
    this.#reportTokenByOwner.clear()
    this.#leaseByOwner.clear()
    for (const managed of this.#marimoByOwner.values()) {
      killTree(managed.child, "SIGKILL")
    }
    this.#marimoByOwner.clear()
  }

  #nextGeneration(ownerId: string): number {
    const next = (this.#generationByOwner.get(ownerId) ?? 0) + 1
    this.#generationByOwner.set(ownerId, next)
    return next
  }

  #assertCurrent(ownerId: string, generation: number): void {
    if (this.#generationByOwner.get(ownerId) !== generation) {
      throw new Error("The interactive preview was closed before it finished starting")
    }
  }

  #marimoLaunch(
    input: StartMarimoInput,
    port: number,
  ): { command: string; args: string[]; env: NodeJS.ProcessEnv } {
    const fixture = isTestMode ? process.env.PI_LAB_TEST_MARIMO_FIXTURE?.trim() : undefined
    if (fixture) {
      const marker = process.env.PI_LAB_TEST_MARIMO_MARKER?.trim() ?? ""
      return {
        command: process.execPath,
        args: [fixture, String(port), marker],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      }
    }
    const launch = buildMarimoLaunch(input.runtime, input.absPath, port)
    return { ...launch, env: { ...process.env } }
  }

  async #waitUntilReady(managed: ManagedMarimo, url: string): Promise<boolean> {
    const deadline = Date.now() + START_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (managed.ended) return false
      const reachable = await fetch(url)
        .then((response) => response.ok)
        .catch(() => false)
      if (reachable) return true
      await delay(START_POLL_MS)
    }
    managed.stderr = `${managed.stderr}\nTimed out waiting for marimo to start`.trim()
    return false
  }

  /**
   * Serve one `pi-lab-report://<token>/<path>` request from the granted report
   * directory: the whole file, or one byte range of it. Hidden files, such as `.env`,
   * are refused as if missing, because a page can send what it reads to the network,
   * unless the user allows them in Settings.
   */
  async handleReportRequest(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const grant = this.#reportGrants.get(url.hostname)
    if (!grant) return new Response("Report preview expired", { status: 404 })
    let requested: string
    try {
      requested = decodeURIComponent(url.pathname.slice(1))
    } catch {
      return new Response("Invalid report path", { status: 400 })
    }
    if (!requested || requested.includes("\0")) {
      return new Response("Invalid report path", { status: 400 })
    }
    let canonical: string
    let size: number
    try {
      canonical = await resolveReportAsset(grant.root, requested)
      if (
        canonical !== grant.page &&
        isHiddenBelow(grant.root, canonical) &&
        !grant.hiddenFilesAllowed()
      ) {
        // A page can ask for any number of names; the notice needs only a few.
        if (grant.refused.size < 20) grant.refused.add(relative(grant.root, canonical))
        return new Response("Report asset not found", { status: 404 })
      }
      const info = await stat(canonical)
      if (!info.isFile()) return new Response("Report asset not found", { status: 404 })
      size = info.size
    } catch {
      return new Response("Report asset not found", { status: 404 })
    }
    const range = parseRange(request.headers.get("range"), size)
    if (range === "invalid") {
      return new Response("Range not satisfiable", {
        status: 416,
        headers: { "content-range": `bytes */${size}` },
      })
    }
    const { start, end } = range ?? { start: 0, end: size - 1 }
    const body =
      size === 0
        ? null
        : (Readable.toWeb(
            createReadStream(canonical, { start, end }),
          ) as ReadableStream<Uint8Array>)
    const headers: Record<string, string> = {
      "content-type": REPORT_TYPES[extname(canonical).toLowerCase()] ?? "application/octet-stream",
      "accept-ranges": "bytes",
      // A page that loads again must get its current styles and images, not kept copies.
      "cache-control": "no-store",
      "content-length": String(size === 0 ? 0 : end - start + 1),
    }
    if (range === null) return new Response(body, { status: 200, headers })
    headers["content-range"] = `bytes ${start}-${end}/${size}`
    return new Response(body, { status: 206, headers })
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms))
}

async function terminateTree(managed: ManagedMarimo): Promise<void> {
  if (managed.ended) return
  killTree(managed.child, "SIGTERM")
  const graceful = await Promise.race([
    managed.exited.then(() => true),
    delay(STOP_GRACE_MS).then(() => false),
  ])
  if (!graceful) {
    killTree(managed.child, "SIGKILL")
    await managed.exited
  }
}

function killTree(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid
  if (!pid) return
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true })
    return
  }
  try {
    process.kill(-pid, signal)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== "ESRCH") throw error
  }
}
