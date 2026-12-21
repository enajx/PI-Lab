import { createHash } from "node:crypto"
import {
  type CustomSignal,
  customSignals,
  type PiLabDatabase,
  type Project,
  projects,
  type SignalOutputItem,
  signalApprovals,
  signalRuns,
} from "@pi-lab/local-db"
import { and, eq, isNull } from "drizzle-orm"
import { z } from "zod"
import type { SignalInfo } from "../../../shared/attention"
import { readRepoConfig } from "../../agents/projectConfig"
import { runNonInteractiveProcess } from "../../automations/nonInteractiveRunner"
import type { AppContext } from "../context"
import type { UntriagedItem } from "./collect"

/** A signal command is stopped after this long and its run counts as failed. */
export const SIGNAL_TIMEOUT_MS = 60_000

const MINUTE_MS = 60_000

/** Where repo config problems show (as the failed item's signal name). */
const REPO_CONFIG_NAME = ".pi-lab/config.json"

/** `{ name, command, intervalMinutes }`, as in Action needed > Signals and the repo config. */
export const signalDefinitionSchema = z.object({
  name: z.string().trim().min(1).max(100),
  command: z
    .string()
    .trim()
    .min(1)
    .max(10_000)
    // Control and text-direction characters can make a command read differently than it runs.
    .refine(
      // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point
      (command) => !/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(command),
      "must not contain control or text-direction characters",
    ),
  intervalMinutes: z.number().int().min(1).max(10_080),
})

/** The `signals` key of `.pi-lab/config.json`. */
const repoSignalsSchema = z.array(signalDefinitionSchema)

/** One line a signal script prints: `{ id, title, detail?, priority?, link? }`. */
const outputLineSchema = z.object({
  id: z.string().min(1).max(500),
  title: z.string().min(1).max(1_000),
  detail: z.string().max(10_000).optional(),
  priority: z.string().min(1).max(100).optional(),
  link: z
    .string()
    .url()
    .refine((url) => /^https?:\/\//i.test(url), "must be an http(s) URL")
    .optional(),
})

/** SHA-256 of a command, stored for approvals and with each run. */
export function commandHash(command: string): string {
  return createHash("sha256").update(command).digest("hex")
}

/** A signal that applies to one project. */
interface ProjectSignal {
  origin: "global" | "repo"
  name: string
  command: string
  intervalMinutes: number
  /** Global signals are always approved; a repo one once its command is. */
  approved: boolean
  /** Why it cannot run (a repo signal named like a global one), or null. */
  problem: string | null
}

/** A project's signals, and why its repo config could not be read (or null). */
interface ProjectSignals {
  signals: ProjectSignal[]
  configError: string | null
}

/**
 * The repo's `signals` (unvalidated), or an error message when the config cannot
 * be read. A project folder that is missing (an unplugged drive) has no signals.
 */
async function repoSignalsValue(
  project: Project,
): Promise<{ value: unknown; error: string | null }> {
  return readRepoConfig(project).then(
    (config) => ({ value: config?.signals, error: null }),
    (error: NodeJS.ErrnoException) =>
      error.code === "ENOENT"
        ? { value: undefined, error: null }
        : { value: undefined, error: error.message },
  )
}

/** The global signals for a project, then its repo signals with their approval. */
export async function projectSignals(
  db: PiLabDatabase,
  project: Project,
  globals: readonly CustomSignal[],
): Promise<ProjectSignals> {
  const signals: ProjectSignal[] = globals
    .filter((signal) => signal.projectIds === null || signal.projectIds.includes(project.id))
    .map((signal) => ({
      origin: "global",
      name: signal.name,
      command: signal.command,
      intervalMinutes: signal.intervalMinutes,
      approved: true,
      problem: null,
    }))
  const repo = await repoSignalsValue(project)
  if (repo.error !== null) return { signals, configError: repo.error }
  if (repo.value === undefined) return { signals, configError: null }
  const parsed = repoSignalsSchema.safeParse(repo.value)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return {
      signals,
      configError: `signals${issue?.path.map((part) => `[${String(part)}]`).join("") ?? ""}: ${issue?.message ?? "invalid"}`,
    }
  }
  const approved = new Set(
    db
      .select({ hash: signalApprovals.commandHash })
      .from(signalApprovals)
      .where(eq(signalApprovals.projectId, project.id))
      .all()
      .map((row) => row.hash),
  )
  const globalNames = new Set(signals.map((signal) => signal.name))
  const repoNames = new Set<string>()
  for (const definition of parsed.data) {
    if (repoNames.has(definition.name)) {
      return { signals, configError: `signal name "${definition.name}" is used twice` }
    }
    repoNames.add(definition.name)
    signals.push({
      origin: "repo",
      ...definition,
      approved: approved.has(commandHash(definition.command)),
      problem: globalNames.has(definition.name)
        ? "a global signal has the same name; rename one of them"
        : null,
    })
  }
  return { signals, configError: null }
}

/** Parse a script's stdout: one JSON object per non-empty line, ids unique. */
function parseOutput(stdout: string): { items: SignalOutputItem[]; error: string | null } {
  const items: SignalOutputItem[] = []
  const ids = new Set<string>()
  const lines = stdout.split("\n")
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim()
    if (line === "") continue
    const fail = (why: string) => ({ items: [], error: `line ${index + 1}: ${why}` })
    let json: unknown
    try {
      json = JSON.parse(line)
    } catch {
      return fail("not JSON")
    }
    const parsed = outputLineSchema.safeParse(json)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      return fail(`${issue?.path.join(".") || "line"} ${issue?.message ?? "invalid"}`)
    }
    if (ids.has(parsed.data.id)) return fail(`id "${parsed.data.id}" is used twice`)
    ids.add(parsed.data.id)
    items.push({
      id: parsed.data.id,
      title: parsed.data.title,
      detail: parsed.data.detail ?? null,
      priority: parsed.data.priority ?? null,
      link: parsed.data.link ?? null,
    })
  }
  return { items, error: null }
}

/** Run one signal in the project root and store its output (or why it failed). */
async function runSignal(
  ctx: AppContext,
  project: Project,
  signal: ProjectSignal,
  now: number,
): Promise<void> {
  const failed = (error: Error) => ({
    code: null,
    signal: null,
    stdout: "",
    stderr: "",
    error: error.message,
  })
  const result = await ctx
    .getAgentLaunchEnvironment()
    .then((loginEnv) =>
      runNonInteractiveProcess({
        command: "/bin/sh",
        args: ["-c", signal.command],
        cwd: project.repoPath,
        env: { ...loginEnv, PI_LAB_PROJECT_ID: project.id, PI_LAB_PROJECT_PATH: project.repoPath },
        timeoutMs: SIGNAL_TIMEOUT_MS,
      }),
    )
    .then((started) => started.completion, failed)
  const stderr = result.stderr.trim().split("\n").slice(-5).join("\n")
  const exitError =
    result.error ??
    (result.code !== 0
      ? `exit code ${result.code ?? result.signal ?? "unknown"}${stderr ? `\n${stderr}` : ""}`
      : null)
  const output = exitError === null ? parseOutput(result.stdout) : { items: [], error: exitError }
  const values = {
    commandHash: commandHash(signal.command),
    ranAt: now,
    items: output.items,
    error: output.error,
  }
  ctx.db
    .insert(signalRuns)
    .values({ projectId: project.id, origin: signal.origin, name: signal.name, ...values })
    .onConflictDoUpdate({
      target: [signalRuns.projectId, signalRuns.origin, signalRuns.name],
      set: values,
    })
    .run()
}

/** Runs in progress, by project and signal, so a slow one is not started twice. */
const running = new Map<string, Promise<void>>()

/**
 * Run every approved signal that is due in every non-archived project: never run,
 * its command changed, or its last run is `intervalMinutes` old. Resolves when
 * those runs (and any still in progress) end. Called on each automation
 * scheduler tick and after a signal is saved or approved.
 */
export async function runDueSignals(ctx: AppContext, now: number): Promise<void> {
  const rows = ctx.db.select().from(projects).where(isNull(projects.archivedAt)).all()
  const globals = ctx.db.select().from(customSignals).all()
  const runs: Promise<void>[] = []
  for (const project of rows) {
    const { signals } = await projectSignals(ctx.db, project, globals)
    for (const signal of signals) {
      if (!signal.approved || signal.problem !== null) continue
      const key = `${project.id}\u0000${signal.origin}\u0000${signal.name}`
      const inProgress = running.get(key)
      if (inProgress) {
        runs.push(inProgress)
        continue
      }
      const last = ctx.db
        .select()
        .from(signalRuns)
        .where(
          and(
            eq(signalRuns.projectId, project.id),
            eq(signalRuns.origin, signal.origin),
            eq(signalRuns.name, signal.name),
          ),
        )
        .get()
      const due =
        !last ||
        last.commandHash !== commandHash(signal.command) ||
        now - last.ranAt >= signal.intervalMinutes * MINUTE_MS
      if (!due) continue
      const run = runSignal(ctx, project, signal, now).finally(() => running.delete(key))
      running.set(key, run)
      runs.push(run)
    }
  }
  await Promise.all(runs)
}

/** Start {@link runDueSignals} without waiting; a failure is logged. */
export function startDueSignals(ctx: AppContext): void {
  runDueSignals(ctx, Date.now()).catch((error: unknown) => {
    console.warn(`[pi-lab server] custom signals run failed: ${String(error)}`)
  })
}

function info(signal: ProjectSignal, state: SignalInfo["state"]): SignalInfo {
  return { name: signal.name, origin: signal.origin, state, command: signal.command }
}

/**
 * The `signal` items of the given projects: each approved signal's last output
 * (or one failed item), one item per repo signal waiting for approval, and one
 * failed item for a repo config that cannot be read.
 */
export async function signalItems(db: PiLabDatabase, rows: Project[]): Promise<UntriagedItem[]> {
  const globals = db.select().from(customSignals).all()
  const items: UntriagedItem[] = []
  for (const project of rows) {
    const base = {
      projectId: project.id,
      projectName: project.name,
      kind: "signal" as const,
      priority: null,
      since: null,
      link: { to: "project" as const },
    }
    const { signals, configError } = await projectSignals(db, project, globals)
    if (configError !== null) {
      items.push({
        ...base,
        key: `signal-failed:${project.id}:${REPO_CONFIG_NAME}`,
        title: REPO_CONFIG_NAME,
        detail: configError,
        signal: { name: REPO_CONFIG_NAME, origin: "repo", state: "failed", command: "" },
        fingerprint: configError,
      })
    }
    const runs = db.select().from(signalRuns).where(eq(signalRuns.projectId, project.id)).all()
    for (const signal of signals) {
      if (signal.problem !== null) {
        items.push({
          ...base,
          key: `signal-failed:${project.id}:${signal.name}`,
          title: signal.name,
          detail: signal.problem,
          signal: info(signal, "failed"),
          fingerprint: signal.problem,
        })
        continue
      }
      if (!signal.approved) {
        items.push({
          ...base,
          key: `signal-approval:${project.id}:${signal.name}`,
          title: signal.name,
          detail: signal.command,
          signal: info(signal, "approval"),
          fingerprint: commandHash(signal.command),
        })
        continue
      }
      const run = runs.find(
        (row) =>
          row.origin === signal.origin &&
          row.name === signal.name &&
          row.commandHash === commandHash(signal.command),
      )
      if (!run) continue
      if (run.error !== null) {
        items.push({
          ...base,
          key: `signal-failed:${project.id}:${signal.name}`,
          title: signal.name,
          detail: run.error,
          signal: info(signal, "failed"),
          fingerprint: run.error.split("\n")[0] ?? run.error,
        })
        continue
      }
      for (const line of run.items) {
        items.push({
          ...base,
          key: `signal:${project.id}:${signal.name}:${line.id}`,
          title: line.title,
          detail: line.detail,
          priority: line.priority,
          link: line.link === null ? base.link : { to: "url", url: line.link },
          signal: info(signal, "items"),
          fingerprint: createHash("sha256")
            .update(JSON.stringify([line.title, line.detail, line.priority, line.link]))
            .digest("hex"),
        })
      }
    }
  }
  return items
}
