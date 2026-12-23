import { execFile } from "node:child_process"
import { readFile, readlink, realpath } from "node:fs/promises"
import { isAbsolute, join, sep } from "node:path"
import { promisify } from "node:util"
import { agentSessions, type PiLabDatabase, projects, worktrees } from "@pi-lab/local-db"
import { eq, ne } from "drizzle-orm"
import { z } from "zod"
import type { ExternalAgentRow } from "../../../shared/projectAgents"
import type { AppContext } from "../context"
import { projectDirectoryInWorktree } from "../workspaces/worktreePath"

type Snapshot = Map<string, ExternalAgentRow[]>
type Root = { projectId: string; path: string; projectPath?: string }
const run = promisify(execFile)
const claudeFile = z.object({
  pid: z.number(),
  cwd: z.string().refine((value) => isAbsolute(value)),
  procStart: z.string().optional(),
  kind: z.string().optional(),
  entrypoint: z.string().optional(),
  status: z.string().optional(),
})
type ClaudeFile = z.infer<typeof claudeFile>

/** A process may exit or replace its file while we read it. */
function unavailable(error: NodeJS.ErrnoException): null {
  if (error.code !== "ENOENT" && error.code !== "ESRCH")
    console.warn("External agent lookup failed", error.code ?? error.name)
  return null
}

/** Read only records for live Claude processes. */
async function readClaude(dir: string, pid: number): Promise<ClaudeFile | null> {
  const parsed = await readFile(join(dir, "sessions", `${pid}.json`), "utf8")
    .then((text) => claudeFile.safeParse(JSON.parse(text)))
    .catch(unavailable)
  if (!parsed?.success) return null
  const cwd = await realpath(parsed.data.cwd).catch(unavailable)
  return cwd ? { ...parsed.data, cwd } : null
}

/** Read cwd once per candidate on Linux, in one lsof call on macOS. */
async function directories(pids: number[]): Promise<Map<number, string>> {
  const paths = new Map<number, string>()
  if (!pids.length) return paths
  if (process.platform === "linux") {
    await Promise.all(
      pids.map(async (pid) => {
        const path = await readlink(`/proc/${pid}/cwd`).catch(unavailable)
        if (path) paths.set(pid, path)
      }),
    )
    return paths
  }
  const { stdout } = await run(
    "/usr/sbin/lsof",
    ["-nP", "-a", "-p", pids.join(","), "-d", "cwd", "-F0n"],
    { timeout: 1500 },
  ).catch((error) => {
    // lsof returns 1 with partial output if a process exits mid-scan.
    if (error.code === 1 && !error.killed) return { stdout: String(error.stdout) }
    throw error
  })
  let pid = 0
  for (const field of stdout.split("\0")) {
    const value = field.replace(/^\n/, "")
    if (value.startsWith("p")) pid = Number(value.slice(1))
    if (value.startsWith("n/")) paths.set(pid, value.slice(1))
  }
  return paths
}

/** Match each interactive process to its most specific project or worktree. */
export async function detectAgents(
  ps: string,
  managed: Set<number>,
  read: (pid: number) => Promise<ClaudeFile | null>,
  lookup: typeof directories,
  roots: Root[],
): Promise<Snapshot> {
  const parents = new Map<number, number>()
  const candidates = new Map<number, { name: string; tty: string; start: string }>()
  for (const line of ps.split("\n")) {
    const [pid, parent, tty, ...rest] = line.trim().split(/\s+/)
    if (!pid || !parent || !tty) continue
    parents.set(Number(pid), Number(parent))
    const name = rest[5]
    if (name === "claude" || name === "codex")
      candidates.set(Number(pid), { name, tty, start: rest.slice(0, 5).join(" ") })
  }
  const agents = await Promise.all(
    Array.from(candidates, async ([pid, { name, tty, start }]) => {
      const seen = new Set<number>()
      let id: number | undefined = pid
      while (id && !seen.has(id)) {
        if (
          managed.has(id) ||
          id === process.pid ||
          (id !== pid && candidates.get(id)?.tty === tty && !tty.startsWith("?"))
        )
          return null
        seen.add(id)
        id = parents.get(id)
      }
      const file = name === "claude" ? await read(pid) : null
      const session =
        file?.pid === pid &&
        (!file.procStart || file.procStart.trim().replace(/\s+/g, " ") === start)
          ? file
          : null
      if (session?.kind && session.kind !== "interactive") return null
      if (!session && tty.startsWith("?")) return null
      const row: ExternalAgentRow = {
        kind: "external",
        pid,
        name:
          name === "codex"
            ? "Codex"
            : session?.entrypoint === "claude-desktop"
              ? "Claude Desktop"
              : "Claude Code",
        status:
          session?.status === "idle" || session?.status === "busy" ? session.status : "running",
      }
      return { row, cwd: session?.cwd }
    }),
  )
  const fallback = await lookup(
    agents.flatMap((agent) => (agent && !agent.cwd ? [agent.row.pid] : [])),
  ).catch((error) => {
    console.warn("External agent working directories unavailable", error.code)
    return new Map<number, string>()
  })
  roots.sort((a, b) => b.path.length - a.path.length)
  const result: Snapshot = new Map()
  for (const agent of agents) {
    if (!agent) continue
    const cwd = agent.cwd ?? fallback.get(agent.row.pid)
    if (!cwd) continue
    const inside = (path: string) =>
      cwd === path || cwd.startsWith(path.endsWith(sep) ? path : path + sep)
    const root = roots.find(({ path, projectPath }) => {
      if (!inside(path)) return false
      if (!projectPath) return true
      const selected = projectDirectoryInWorktree(projectPath, path)
      return selected !== null && inside(selected)
    })
    if (!root) continue
    const rows = result.get(root.projectId) ?? []
    rows.push(agent.row)
    result.set(root.projectId, rows)
  }
  return result
}

/** A daemon lists both agent PTYs and ordinary terminals. Exclude only managed agents. */
async function scan(ctx: AppContext): Promise<Snapshot> {
  if (process.platform !== "darwin" && process.platform !== "linux") return new Map()
  const name = process.platform === "darwin" ? "ucomm" : "comm"
  const { stdout } = await run(
    "/bin/ps",
    ["-U", String(process.getuid?.()), "-o", `pid=,ppid=,tty=,lstart=,${name}=`],
    { env: { ...process.env, TZ: "UTC", LC_ALL: "C" }, timeout: 1500 },
  )
  const ids = new Set(
    ctx.db
      .select({ id: agentSessions.sessionId })
      .from(agentSessions)
      .where(ne(agentSessions.state, "exited"))
      .all()
      .map((row) => row.id),
  )
  const sessions = ids.size ? await (await ctx.getDaemonClient()).list() : []
  const managed = new Set(sessions.flatMap((s) => (s.pid && ids.has(s.id) ? [s.pid] : [])))
  const roots = [
    ...ctx.db.select({ projectId: projects.id, path: projects.repoPath }).from(projects).all(),
    ...ctx.db
      .select({
        projectId: worktrees.projectId,
        path: worktrees.path,
        projectPath: projects.repoPath,
      })
      .from(worktrees)
      .innerJoin(projects, eq(projects.id, worktrees.projectId))
      .all(),
  ]
  const dir = process.env.CLAUDE_CONFIG_DIR || join(ctx.skillsHomeDir, ".claude")
  return detectAgents(stdout, managed, (pid) => readClaude(dir, pid), directories, roots)
}

/** Share the pending result across project views. No timer runs when the box closes. */
export function sharedScan() {
  let next = 0
  let pending: Promise<Snapshot> | undefined
  return (now: number, load: () => Promise<Snapshot>): Promise<Snapshot> => {
    if (!pending || now >= next) {
      next = now + 5000
      pending = load().catch((error) => {
        console.warn("External agent scan failed", error.code ?? error.message)
        return new Map()
      })
    }
    return pending
  }
}
const scans = new WeakMap<PiLabDatabase, ReturnType<typeof sharedScan>>()

/** External rows never enter the session table or activity monitor. */
export async function externalAgents(
  ctx: AppContext,
  projectId: string,
): Promise<ExternalAgentRow[]> {
  let read = scans.get(ctx.db)
  if (!read) {
    read = sharedScan()
    scans.set(ctx.db, read)
  }
  return (await read(Date.now(), () => scan(ctx))).get(projectId) ?? []
}
