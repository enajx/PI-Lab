import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join, relative, sep } from "node:path"
import { promisify } from "node:util"
import { type PiLabDatabase, type Project, projects, resolveDataDir } from "@pi-lab/local-db"
import { TRPCError } from "@trpc/server"
import { githubSetupMessage } from "../../../../shared/githubSetup"
import { githubCheckoutProblem } from "../../../git/githubSetup"
import { type ParsedTask, parseTaskDocument, type TaskFields, taskRevision } from "./markdown"
import type { ScienceTask, TaskSelector } from "./model"
import {
  createTask,
  discoverTaskFile,
  listProjectTasks,
  onTaskFileWritten,
  updateTask,
} from "./store"

const execFileAsync = promisify(execFile)

/** How often PI Lab pulls linked GitHub issues (it also pulls when Tasks opens). */
export const ISSUE_SYNC_INTERVAL_MS = 180_000

/** What PI Lab keeps in sync between a task and its GitHub issue. */
export interface IssueFields {
  title: string
  /** The issue body; the task's details. */
  body: string
  /** The issue is closed; the task is done. */
  closed: boolean
  /** Issue labels that can be written as `#label/` tags, sorted. */
  labels: string[]
  /** The issue's first assignee; the task's `#owner/`. */
  assignee: string | null
}

export type IssueField = keyof IssueFields

const FIELDS: IssueField[] = ["title", "body", "closed", "labels", "assignee"]

/** Fields changed both in the TODO Markdown and on GitHub since the last sync, with both values. */
export interface IssueConflict {
  fields: IssueField[]
  todo: Partial<IssueFields>
  github: Partial<IssueFields>
  /**
   * "github" when the TODO's owner is one of PI Lab's agents (written by an
   * older agent start) and the issue has another assignee: the TODO view
   * preselects Keep GitHub.
   */
  preselect?: "github"
}

/** What the Tasks view shows of a linked task's sync. */
export interface IssueSyncInfo {
  url: string | null
  conflict: IssueConflict | null
  /** Why the last sync of this issue failed, or null. */
  error: string | null
  syncedAt: number | null
}

/** Kept per linked issue: the values both sides had at the last sync, per field. */
interface IssueRecord extends IssueSyncInfo {
  base: Partial<IssueFields>
}

/** An issue as `gh issue view/list --json` gives it. */
interface GhIssue {
  number: number
  title: string
  body: string
  state: "OPEN" | "CLOSED"
  url: string
  labels: Array<{ name: string }>
  assignees: Array<{ login: string }>
}

const ISSUE_JSON = "number,title,body,state,url,labels,assignees"

/** A comment of an issue, shown read-only in the TODO view. */
export interface IssueComment {
  author: string
  body: string
  createdAt: string
}

/** An issue found by the link search. */
export interface IssueSummary {
  number: number
  title: string
  state: "OPEN" | "CLOSED"
}

/**
 * Run the GitHub CLI in the project's main checkout (gh picks the repository
 * from its remotes, as for pull requests) and return its output. A failure is
 * thrown with a message the user can act on.
 */
async function gh(repoPath: string, args: string[]): Promise<string> {
  const checkoutProblem = await githubCheckoutProblem(repoPath)
  if (checkoutProblem) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: checkoutProblem })
  }
  const result = await execFileAsync("gh", args, {
    cwd: repoPath,
    timeout: 30_000,
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
  }).then(
    ({ stdout }) => ({ ok: true as const, stdout }),
    (error: { code?: string; stderr?: string; message?: string }) => ({
      ok: false as const,
      error,
    }),
  )
  if (result.ok) return result.stdout
  if (result.error.code === "ENOENT") {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "GitHub CLI (gh) not found. Install it and sign in with `gh auth login` to sync GitHub issues.",
    })
  }
  const reason = (result.error.stderr || result.error.message || "").trim()
  const setup = githubSetupMessage(reason)
  if (setup) throw new TRPCError({ code: "PRECONDITION_FAILED", message: setup })
  if (/gh auth login/.test(reason)) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "GitHub CLI (gh) is not signed in. Run `gh auth login` to sync GitHub issues.",
    })
  }
  throw new TRPCError({
    code: "BAD_GATEWAY",
    message: `gh ${args.slice(0, 2).join(" ")}: ${reason.split("\n")[0] || "failed"}`,
  })
}

async function viewIssue(repoPath: string, issue: number): Promise<GhIssue> {
  return JSON.parse(
    await gh(repoPath, ["issue", "view", String(issue), "--json", ISSUE_JSON]),
  ) as GhIssue
}

/** A label that can be written as a `#label/` tag (no space, no `#`). */
function isTagLabel(name: string): boolean {
  return /^[^\s#]{1,100}$/.test(name)
}

/** Line endings, spaces on blank lines and blank space at the ends do not count as a change. */
function normalizeBody(text: string): string {
  return text
    .replaceAll("\r\n", "\n")
    .replace(/^[ \t]+$/gm, "")
    .replace(/^(?:[ \t]*\n)+/, "")
    .trimEnd()
}

const HEADING_LINE = /^([ \t]*)(#{1,6}(?:[ \t]|$))/
const ESCAPED_HEADING_LINE = /^([ \t]*)\\(#{1,6}(?:[ \t]|$))/
const CHECKBOX_LINE = /^([ \t]*(?:[-+*]|\d+[.)])[ \t]+)\[([ xX~])\]/
const ESCAPED_CHECKBOX_LINE = /^([ \t]*(?:[-+*]|\d+[.)])[ \t]+)\\\[([ xX~])\]/
const FENCE_LINE = /^([ \t]*)(`{3,}|~{3,})/
const ESCAPED_FENCE_LINE = /^([ \t]*)\\(`{3,}|~{3,})/

/**
 * An issue body as task details. Headings, checkboxes and code fences are
 * escaped (`\#`, `- \[ ]`, `` \``` ``), so they do not end the task's block,
 * become sub-tasks, or hide the tasks after it.
 */
export function bodyToDetails(body: string): string {
  return normalizeBody(body)
    .split("\n")
    .map((line) =>
      line
        .replace(HEADING_LINE, "$1\\$2")
        .replace(CHECKBOX_LINE, "$1\\[$2]")
        .replace(FENCE_LINE, "$1\\$2"),
    )
    .join("\n")
}

/** Task details as an issue body (the escapes of {@link bodyToDetails} removed). */
export function detailsToBody(details: string): string {
  return normalizeBody(details)
    .split("\n")
    .map((line) =>
      line
        .replace(ESCAPED_HEADING_LINE, "$1$2")
        .replace(ESCAPED_CHECKBOX_LINE, "$1[$2]")
        .replace(ESCAPED_FENCE_LINE, "$1$2"),
    )
    .join("\n")
}

function remoteFields(issue: GhIssue): IssueFields {
  return {
    title: issue.title.trim(),
    body: normalizeBody(issue.body ?? ""),
    closed: issue.state === "CLOSED",
    labels: [...new Set(issue.labels.map((label) => label.name).filter(isTagLabel))].sort(),
    assignee: issue.assignees[0]?.login ?? null,
  }
}

/** The task's values in issue terms. */
function localFields(
  task: Pick<ScienceTask, "title" | "details" | "status" | "labels" | "owner">,
): IssueFields {
  return {
    title: task.title,
    body: detailsToBody(task.details),
    closed: task.status === "done",
    labels: [...new Set(task.labels)].sort(),
    assignee: task.owner,
  }
}

/**
 * An owner that is one of PI Lab's agents (written by an older agent start) is
 * not a GitHub user and is never sent. With no assignee on the issue the task
 * stays as it is. With another assignee it is a conflict, unless the user
 * already chose Keep GitHub (the agent id is then the last synced value, so the
 * issue's assignee is pulled).
 */
function agentOwnerMerge(
  agentOwner: string,
  base: Partial<IssueFields>,
  merged: ReturnType<typeof mergeIssue>,
  remote: IssueFields,
): ReturnType<typeof mergeIssue> & { preselect: boolean } {
  const { assignee: _push, ...push } = merged.push
  const { assignee: _pull, ...pull } = merged.pull
  const others = merged.conflict.filter((field) => field !== "assignee")
  const next = { ...merged.base }
  if (remote.assignee === null) {
    next.assignee = null
    return { push, pull, conflict: others, base: next, preselect: false }
  }
  if (base.assignee === agentOwner) {
    next.assignee = remote.assignee
    return {
      push,
      pull: { ...pull, assignee: remote.assignee },
      conflict: others,
      base: next,
      preselect: false,
    }
  }
  if ("assignee" in base) next.assignee = base.assignee
  else delete next.assignee
  return { push, pull, conflict: [...others, "assignee"], base: next, preselect: true }
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * Three-way merge per field against the values of the last sync: a field
 * changed on one side only goes to the other side; changed on both (or never
 * synced and different) it is a conflict and stays as it is on both sides.
 */
function mergeIssue(
  base: Partial<IssueFields>,
  local: IssueFields,
  remote: IssueFields,
): {
  push: Partial<IssueFields>
  pull: Partial<IssueFields>
  conflict: IssueField[]
  base: Partial<IssueFields>
} {
  const push: Partial<IssueFields> = {}
  const pull: Partial<IssueFields> = {}
  const conflict: IssueField[] = []
  const next: Partial<IssueFields> = {}
  const put = (target: Partial<IssueFields>, field: IssueField, value: unknown) => {
    ;(target as Record<IssueField, unknown>)[field] = value
  }
  for (const field of FIELDS) {
    const known = field in base
    if (same(local[field], remote[field])) put(next, field, local[field])
    else if (known && same(base[field], local[field])) {
      put(pull, field, remote[field])
      put(next, field, remote[field])
    } else if (known && same(base[field], remote[field])) {
      put(push, field, local[field])
      put(next, field, local[field])
    } else {
      conflict.push(field)
      if (known) put(next, field, base[field])
    }
  }
  return { push, pull, conflict, base: next }
}

function pick(fields: IssueFields, names: IssueField[]): Partial<IssueFields> {
  return Object.fromEntries(names.map((name) => [name, fields[name]])) as Partial<IssueFields>
}

/**
 * Send the changed fields to the issue; labels the repository lacks are
 * created first. The assignee goes in a call of its own, so an owner GitHub
 * refuses does not stop the other fields; its failure is returned.
 */
async function pushIssue(
  repoPath: string,
  issue: number,
  push: Partial<IssueFields>,
  remote: IssueFields,
): Promise<{ assigneeError: string | null }> {
  const args = ["issue", "edit", String(issue)]
  if (push.title !== undefined) args.push("--title", push.title)
  if (push.body !== undefined) args.push("--body", push.body)
  if (push.labels !== undefined) {
    const add = push.labels.filter((name) => !remote.labels.includes(name))
    const remove = remote.labels.filter((name) => !push.labels?.includes(name))
    if (add.length > 0) await ensureLabels(repoPath, add)
    for (const name of add) args.push("--add-label", name)
    for (const name of remove) args.push("--remove-label", name)
  }
  if (args.length > 3) await gh(repoPath, args)
  if (push.closed !== undefined) {
    await gh(repoPath, ["issue", push.closed ? "close" : "reopen", String(issue)])
  }
  if (push.assignee === undefined) return { assigneeError: null }
  const assignee = ["issue", "edit", String(issue)]
  if (remote.assignee) assignee.push("--remove-assignee", remote.assignee)
  if (push.assignee) assignee.push("--add-assignee", push.assignee)
  return gh(repoPath, assignee).then(
    () => ({ assigneeError: null }),
    (error: unknown) => ({
      assigneeError: `Assignee ${push.assignee ?? "(none)"} not sent: ${
        error instanceof Error ? error.message : String(error)
      }`,
    }),
  )
}

async function ensureLabels(repoPath: string, names: string[]): Promise<void> {
  const existing = new Set(
    (
      JSON.parse(
        await gh(repoPath, ["label", "list", "--json", "name", "--limit", "1000"]),
      ) as Array<{
        name: string
      }>
    ).map((label) => label.name.toLowerCase()),
  )
  for (const name of names) {
    if (!existing.has(name.toLowerCase())) await gh(repoPath, ["label", "create", "--", name])
  }
}

/** The task patch that writes issue values into the TODO Markdown. */
function pullPatch(task: ParsedTask, pull: Partial<IssueFields>): Partial<TaskFields> {
  return {
    ...(pull.title === undefined ? {} : { title: pull.title }),
    ...(pull.body === undefined ? {} : { details: bodyToDetails(pull.body) }),
    ...(pull.closed === undefined
      ? {}
      : { status: pull.closed ? "done" : task.status === "done" ? "planned" : task.status }),
    ...(pull.labels === undefined ? {} : { labels: pull.labels }),
    ...(pull.assignee === undefined ? {} : { owner: pull.assignee }),
  }
}

// ---- Kept sync records (`issue-sync.json` in PI Lab's data folder) ----

const recordSets = new Map<string, Map<string, IssueRecord>>()
let saving: Promise<void> = Promise.resolve()

function recordFile(): string {
  return join(resolveDataDir(), "issue-sync.json")
}

function records(): Map<string, IssueRecord> {
  const file = recordFile()
  let entries = recordSets.get(file)
  if (!entries) {
    entries = existsSync(file)
      ? new Map(
          Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, IssueRecord>),
        )
      : new Map()
    recordSets.set(file, entries)
  }
  return entries
}

function saveRecords(): Promise<void> {
  const next = saving.then(async () => {
    const file = recordFile()
    await mkdir(dirname(file), { recursive: true })
    const temporary = `${file}.${randomUUID()}.tmp`
    await writeFile(temporary, JSON.stringify(Object.fromEntries(records())), { mode: 0o600 })
    await rename(temporary, file)
  })
  saving = next.catch(() => undefined)
  return next
}

function recordKey(projectId: string, relPath: string, issue: number): string {
  return JSON.stringify([projectId, relPath, issue])
}

function emptyRecord(): IssueRecord {
  return { base: {}, url: null, conflict: null, error: null, syncedAt: null }
}

/** The sync state of a linked task, for the Tasks view. */
export function issueSyncInfo(projectId: string, relPath: string, issue: number): IssueSyncInfo {
  const record = records().get(recordKey(projectId, relPath, issue)) ?? emptyRecord()
  return {
    url: record.url,
    conflict: record.conflict,
    error: record.error,
    syncedAt: record.syncedAt,
  }
}

// ---- Sync ----

/** What a sync needs from the server: the database and the ids of PI Lab's agents. */
export interface IssueSyncContext {
  db: PiLabDatabase
  agentCatalog: readonly { id: string }[]
}

/** Read and parse a project's task file, or null when it does not exist. */
async function readDocument(project: Project, relPath: string) {
  const content = await readFile(join(project.repoPath, relPath), "utf8").catch(
    (error: { code?: string }) => {
      if (error.code === "ENOENT") return null
      throw error
    },
  )
  return content === null ? null : parseTaskDocument(content, project, relPath)
}

/**
 * Sync every linked task of one TODO file with its issue: push the fields
 * changed in the Markdown, pull the fields changed on GitHub, and record the
 * fields changed on both sides as a conflict for the user to settle. A failure
 * is kept with that issue (shown in Tasks) and the other issues go on.
 */
async function syncIssueFile(
  context: IssueSyncContext,
  project: Project,
  relPath: string,
  mode: SyncMode,
): Promise<void> {
  const document = await readDocument(project, relPath)
  if (!document) return
  const path = join(project.repoPath, relPath)
  if (mode === "if-changed" && syncedRevisions.get(path) === document.revision) return
  syncedRevisions.set(path, document.revision)
  const numbers = document.tasks.flatMap((task) => (task.issue === null ? [] : [task.issue]))
  if (numbers.length === 0) return
  const agentIds = new Set(context.agentCatalog.map((agent) => agent.id))
  for (const issue of new Set(numbers)) {
    const key = recordKey(project.id, relPath, issue)
    const record = records().get(key) ?? emptyRecord()
    if (numbers.filter((number) => number === issue).length > 1) {
      records().set(key, {
        ...record,
        error: `Issue #${issue} is linked from more than one task; keep one #issue/${issue} tag.`,
      })
      continue
    }
    // One issue's failure is recorded and shown; the other issues still sync.
    try {
      records().set(key, await syncIssue(project, relPath, issue, record, agentIds))
    } catch (error) {
      records().set(key, {
        ...record,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  await saveRecords()
}

async function syncIssue(
  project: Project,
  relPath: string,
  issue: number,
  record: IssueRecord,
  agentIds: Set<string>,
): Promise<IssueRecord> {
  const ghIssue = await viewIssue(project.repoPath, issue)
  // Read the file after the network call, so the revision written against is current.
  const document = await readDocument(project, relPath)
  const task = document?.tasks.find((candidate) => candidate.issue === issue)
  if (!document || !task) return record
  syncedRevisions.set(join(project.repoPath, relPath), document.revision)
  const remote = remoteFields(ghIssue)
  const local = localFields(task)
  const agentOwner = task.owner !== null && agentIds.has(task.owner) ? task.owner : null
  const merged = agentOwner
    ? agentOwnerMerge(agentOwner, record.base, mergeIssue(record.base, local, remote), remote)
    : { ...mergeIssue(record.base, local, remote), preselect: false }
  const { assigneeError } =
    Object.keys(merged.push).length > 0
      ? await pushIssue(project.repoPath, issue, merged.push, remote)
      : { assigneeError: null }
  if (Object.keys(merged.pull).length > 0) {
    const written = await updateTask({
      project,
      relPath,
      expectedRevision: document.revision,
      selector: { sourceStart: task.source.start },
      patch: pullPatch(task, merged.pull),
    })
    syncedRevisions.set(join(project.repoPath, relPath), written.revision)
  }
  // A refused assignee keeps its last synced value, so it is tried again and the error stays.
  const base = assigneeError
    ? { ...merged.base, assignee: record.base.assignee ?? remote.assignee }
    : merged.base
  return {
    base,
    url: ghIssue.url,
    conflict:
      merged.conflict.length > 0
        ? {
            fields: merged.conflict,
            todo: pick(local, merged.conflict),
            github: pick(remote, merged.conflict),
            ...(merged.preselect && merged.conflict.includes("assignee")
              ? { preselect: "github" as const }
              : {}),
          }
        : null,
    error: assigneeError,
    syncedAt: Date.now(),
  }
}

/**
 * `always`: a full sync (pulls too). `if-changed`: after a TODO write, only
 * when the file is not as the last sync read or wrote it (a sync's own writes
 * start no second sync).
 */
type SyncMode = "always" | "if-changed"

/** The revision of each TODO file as the last sync read or wrote it. */
const syncedRevisions = new Map<string, string>()

/** The run scheduled but not started yet (per file and mode), and the last queued work per file. */
const waiting = new Map<string, Promise<void>>()
const tails = new Map<string, Promise<void>>()

/** Run `work` after the work queued so far for this TODO file (syncs and conflict choices). */
function enqueue<T>(path: string, work: () => Promise<T>): Promise<T> {
  const run = (tails.get(path) ?? Promise.resolve()).then(work)
  tails.set(
    path,
    run.then(
      () => undefined,
      () => undefined,
    ),
  )
  return run
}

/**
 * Sync a TODO file's linked issues after the work queued for it. Calls made
 * while a sync of the same mode waits to start share that sync.
 */
export function syncIssues(
  context: IssueSyncContext,
  project: Project,
  relPath: string,
  mode: SyncMode,
): Promise<void> {
  const path = join(project.repoPath, relPath)
  const key = `${path}\n${mode}`
  const pending = waiting.get(key)
  if (pending) return pending
  const run = enqueue(path, () => {
    waiting.delete(key)
    return syncIssueFile(context, project, relPath, mode)
  })
  waiting.set(key, run)
  return run
}

/** Resolves once every sync started so far has ended (for tests). */
export async function issueSyncsIdle(): Promise<void> {
  while (true) {
    const runs = [...tails.values()]
    await Promise.all(runs)
    if ([...tails.values()].every((tail, index) => tail === runs[index])) return
  }
}

/** Sync linked issues across projects, or only in the specified project. */
export async function syncAllIssues(context: IssueSyncContext, projectId?: string): Promise<void> {
  const projectRows = context.db
    .select()
    .from(projects)
    .all()
    .filter((project) => projectId === undefined || project.id === projectId)
  const listing = await listProjectTasks(projectRows)
  await Promise.all(
    listing.sources.flatMap((source) => {
      const project = projectRows.find((row) => row.id === source.projectId)
      return project && source.state === "ready" && source.relPath
        ? [syncIssues(context, project, source.relPath, "always")]
        : []
    }),
  )
}

/**
 * Push after each TODO write PI Lab makes, and pull every
 * {@link ISSUE_SYNC_INTERVAL_MS}. Failures that are not an issue's own are
 * logged. Returns the function that stops it.
 */
export function watchIssueSync(options: {
  context: () => IssueSyncContext
  logger: Pick<Console, "warn">
}): () => void {
  const warn = (error: unknown) =>
    options.logger.warn(`[pi-lab] GitHub issue sync failed: ${String(error)}`)
  const stopListening = onTaskFileWritten((path) => {
    const context = options.context()
    const project = context.db
      .select()
      .from(projects)
      .all()
      .filter((row) => path.startsWith(row.repoPath + sep))
      .sort((a, b) => b.repoPath.length - a.repoPath.length)[0]
    if (!project) return
    void syncIssues(context, project, relative(project.repoPath, path), "if-changed").catch(warn)
  })
  let busy = false
  const timer = setInterval(() => {
    if (busy) return
    busy = true
    void syncAllIssues(options.context())
      .catch(warn)
      .finally(() => {
        busy = false
      })
  }, ISSUE_SYNC_INTERVAL_MS)
  return () => {
    stopListening()
    clearInterval(timer)
  }
}

// ---- Link, create, import, settle a conflict ----

/** The project's TODO file: the chosen one, else the discovered one, else `TODO.md`. */
async function projectTaskFile(project: Project): Promise<string> {
  if (project.taskRelPath) return project.taskRelPath
  const discovered = await discoverTaskFile(project.repoPath)
  if (discovered.state === "ready" && discovered.relPath) return discovered.relPath
  if (discovered.state === "missing") return "TODO.md"
  throw new TRPCError({
    code: "CONFLICT",
    message: `Choose the project's TODO file first (${discovered.candidates.join(", ")})`,
  })
}

/** Issues of the project's repository whose title matches `query` (all, newest first, when empty). */
export async function searchIssues(project: Project, query: string): Promise<IssueSummary[]> {
  const args = ["issue", "list", "--state", "all", "--json", "number,title,state", "--limit", "30"]
  if (query.trim()) args.push("--search", query.trim())
  return (JSON.parse(await gh(project.repoPath, args)) as IssueSummary[]).map((issue) => ({
    number: issue.number,
    title: issue.title,
    state: issue.state,
  }))
}

/** The comments of an issue, oldest first. */
export async function issueComments(project: Project, issue: number): Promise<IssueComment[]> {
  const parsed = JSON.parse(
    await gh(project.repoPath, ["issue", "view", String(issue), "--json", "comments"]),
  ) as { comments: Array<{ author: { login: string } | null; body: string; createdAt: string }> }
  return parsed.comments.map((comment) => ({
    author: comment.author?.login ?? "ghost",
    body: comment.body,
    createdAt: comment.createdAt,
  }))
}

interface TaskTarget {
  project: Project
  relPath: string
  expectedRevision: string
  selector: TaskSelector
}

/**
 * Link a task to an existing issue (`#issue/<number>`) and sync it. Fields
 * that differ between the task and the issue become a conflict for the user.
 */
export async function linkIssue(
  context: IssueSyncContext,
  target: TaskTarget & { issue: number },
): Promise<{ task: ScienceTask; revision: string }> {
  const document = await readDocument(target.project, target.relPath)
  const other = document?.tasks.find((task) => task.issue === target.issue)
  if (other) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `Issue #${target.issue} is already linked to "${other.title}"`,
    })
  }
  await viewIssue(target.project.repoPath, target.issue)
  records().delete(recordKey(target.project.id, target.relPath, target.issue))
  const linked = await updateTask({ ...target, patch: { issue: target.issue } })
  await syncIssues(context, target.project, target.relPath, "always")
  return linked
}

/**
 * Create an issue from a task (its title and details), link it and sync it,
 * which also sends the labels, the assignee and a done task's closed state.
 */
export async function createIssueFromTask(
  context: IssueSyncContext,
  target: TaskTarget,
): Promise<{ task: ScienceTask; revision: string }> {
  // A first write gives the task an id, so it can be found again after the gh call.
  const tagged = await updateTask({ ...target, patch: {} })
  if (tagged.task.issue !== null) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `This task is already linked to issue #${tagged.task.issue}`,
    })
  }
  const id = tagged.task.id
  if (!id) throw new Error("The task got no id")
  const body = detailsToBody(tagged.task.details)
  const url = (
    await gh(target.project.repoPath, [
      "issue",
      "create",
      "--title",
      tagged.task.title,
      "--body",
      body,
    ])
  ).trim()
  const issue = Number(url.match(/\/issues\/(\d+)$/)?.[1])
  if (!Number.isInteger(issue) || issue <= 0) {
    throw new Error(`gh issue create gave no issue link: ${url.slice(0, 200)}`)
  }
  const key = recordKey(target.project.id, target.relPath, issue)
  // Kept before the link is written: the write starts a sync, which needs these values.
  records().set(key, {
    ...emptyRecord(),
    url,
    base: { title: tagged.task.title, body, closed: false, labels: [], assignee: null },
  })
  const content = await readFile(join(target.project.repoPath, target.relPath), "utf8")
  const linked = await updateTask({
    project: target.project,
    relPath: target.relPath,
    expectedRevision: taskRevision(content),
    selector: { id },
    patch: { issue },
  }).catch((error: unknown) => {
    records().delete(key)
    throw new TRPCError({
      code: "CONFLICT",
      message: `Issue #${issue} was created on GitHub but could not be linked to the task: ${
        error instanceof Error ? error.message : String(error)
      }`,
    })
  })
  await syncIssues(context, target.project, target.relPath, "always")
  return linked
}

/** The most open issues one import reads (the newest). */
const IMPORT_LIMIT = 200

/**
 * Add the repository's open issues that no task links yet as planned tasks at
 * the end of the project's TODO file, each linked to its issue.
 */
export async function importIssues(
  project: Project,
): Promise<{ imported: number; limited: boolean }> {
  const relPath = await projectTaskFile(project)
  const issues = JSON.parse(
    await gh(project.repoPath, [
      "issue",
      "list",
      "--state",
      "open",
      "--json",
      ISSUE_JSON,
      "--limit",
      String(IMPORT_LIMIT),
    ]),
  ) as GhIssue[]
  const document = await readDocument(project, relPath)
  const linked = new Set(document?.tasks.map((task) => task.issue) ?? [])
  let revision = document?.revision ?? null
  let imported = 0
  for (const issue of [...issues].sort((a, b) => a.number - b.number)) {
    if (linked.has(issue.number)) continue
    const fields = remoteFields(issue)
    records().set(recordKey(project.id, relPath, issue.number), {
      ...emptyRecord(),
      url: issue.url,
      base: fields,
      syncedAt: Date.now(),
    })
    const created = await createTask({
      project,
      relPath,
      expectedRevision: revision,
      fields: {
        title: fields.title,
        details: bodyToDetails(fields.body),
        status: "planned",
        priority: null,
        labels: fields.labels,
        owner: fields.assignee,
        rq: null,
        review: null,
        blocks: [],
        blockedBy: [],
        related: [],
        resourceTags: [],
        issue: issue.number,
      },
    })
    revision = created.revision
    imported += 1
  }
  await saveRecords()
  // gh lists at most IMPORT_LIMIT issues; the user is told when there may be more.
  return { imported, limited: issues.length >= IMPORT_LIMIT }
}

/**
 * Settle a conflict: keep the TODO values (sent to the issue) or the GitHub
 * values (written to the task), then sync.
 */
export async function resolveIssueConflict(
  context: IssueSyncContext,
  input: { project: Project; relPath: string; issue: number; keep: "todo" | "github" },
): Promise<void> {
  const key = recordKey(input.project.id, input.relPath, input.issue)
  // Queued with the syncs of the file, so a sync that runs now can't put the conflict back.
  await enqueue(join(input.project.repoPath, input.relPath), async () => {
    const record = records().get(key)
    if (!record?.conflict) {
      throw new TRPCError({ code: "NOT_FOUND", message: `Issue #${input.issue} has no conflict` })
    }
    // The side not kept becomes the last synced value, so the kept side counts as the change.
    const base = {
      ...record.base,
      ...(input.keep === "todo" ? record.conflict.github : record.conflict.todo),
    }
    // Keeping a TODO whose owner is a PI Lab agent: the agent id is not sent, the
    // issue's assignee is removed (the TODO names no person).
    const github = record.conflict.github.assignee
    if (input.keep === "todo" && record.conflict.preselect === "github" && github) {
      await gh(input.project.repoPath, [
        "issue",
        "edit",
        String(input.issue),
        "--remove-assignee",
        github,
      ])
      base.assignee = null
    }
    records().set(key, { ...record, base, conflict: null })
    await saveRecords()
  })
  await syncIssues(context, input.project, input.relPath, "always")
}
