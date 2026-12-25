import { execFile } from "node:child_process"
import { readFile } from "node:fs/promises"
import { isAbsolute, join, relative, sep } from "node:path"
import { promisify } from "node:util"
import {
  agentSessions,
  getSettingsOrDefaults,
  type PiLabDatabase,
  projects,
  workspaces,
} from "@pi-lab/local-db"
import { TRPCError } from "@trpc/server"
import { eq } from "drizzle-orm"
import { githubSetupMessage } from "../../../../shared/githubSetup"
import type { ActivityRegistry } from "../../../activity"
import { runGit } from "../../../git"
import { githubCheckoutProblem } from "../../../git/githubSetup"
import { listTaskSessions } from "../../sessions/taskSessions"
import { workspaceWorkingDir } from "../../workspaces"
import type { AgentReviewer, ReviewTarget } from "./agentReview"
import { readProjectImage } from "./image"
import { parseTaskDocument, taskRevision } from "./markdown"
import { updateTask } from "./store"

const execFileAsync = promisify(execFile)

/**
 * Put a task in review when the newest agent session started for it ends its
 * turn as Done (each new turn-complete wait the activity registry reports
 * while this watch runs), while Settings > Review says agent work needs
 * approval. A turn whose last message asks the user something (see
 * {@link asksUser}) is not finished work; a wait for a permission or an answer
 * is not a turn-complete wait. A wait the session was already in when the
 * watch first saw it (at a server start) is not a new end of turn. A task that
 * is already done or in review is left as it is. With an agent approver in
 * Settings, the `agentReviewer` then reviews the work of a finished turn (see
 * {@link AgentReviewer}); the end of a turn in which a session answered its own
 * review question gives its verdict instead. Failures are logged. Returns the
 * function that stops watching.
 */
export function watchTaskReviews(options: {
  registry: ActivityRegistry
  db: PiLabDatabase
  /** The agent's last text message (from its transcript), or null when there is none. */
  lastMessage: (sessionId: string) => Promise<string | null>
  logger: Pick<Console, "warn">
  agentReviewer?: AgentReviewer
}): () => void {
  // The last turn-complete wait handled per session.
  const handled = new Map<string, number>()
  return options.registry.subscribe(({ snapshot }) => {
    for (const record of snapshot.sessions) {
      if (record.state === "exited") {
        handled.delete(record.sessionId)
        options.agentReviewer?.forget(record.sessionId)
        continue
      }
      const firstSeen = !handled.has(record.sessionId)
      if (firstSeen) handled.set(record.sessionId, -1)
      if (record.state !== "waiting" || record.waitingReason !== "turn-complete") continue
      if (handled.get(record.sessionId) === record.waitingEpisode) continue
      handled.set(record.sessionId, record.waitingEpisode)
      // Already waiting when first seen: the turn ended before this watch ran.
      if (firstSeen) continue
      const reviewer = options.agentReviewer
      const reviewed =
        reviewer?.isAsked(record.sessionId) === true
          ? reviewer.afterSelfReview(record.sessionId)
          : markForReview(options.db, options.lastMessage, record.sessionId).then(
              async (target) => {
                if (target && reviewer) await reviewer.afterReview(target)
              },
            )
      void reviewed.catch((error: unknown) => {
        options.logger.warn(
          `[pi-lab] task of agent session ${record.sessionId} not put in review: ${String(error)}`,
        )
      })
    }
  })
}

/** Attempts at writing `#status/review` when another write changed the TODO file meanwhile. */
const REVIEW_WRITE_ATTEMPTS = 3

/**
 * Whether an agent's message asks the user something: its last line ends with
 * a question mark (Markdown marks and quotes after it aside), or it has the
 * "NEED FROM YOU" marker.
 */
export function asksUser(message: string): boolean {
  if (/NEED FROM YOU/i.test(message)) return true
  const lastLine = message.trim().split("\n").at(-1) ?? ""
  return /\?[\s*_`'"»”)\]]*$/.test(lastLine)
}

/**
 * Put the session's task in review; returns the task when this did it, else
 * null. A turn that ends with a question to the user does not count as finished.
 */
async function markForReview(
  db: PiLabDatabase,
  lastMessage: (sessionId: string) => Promise<string | null>,
  sessionId: string,
): Promise<ReviewTarget | null> {
  const row = db.select().from(agentSessions).where(eq(agentSessions.sessionId, sessionId)).get()
  if (!row?.taskId || !row.taskRelPath) return null
  if (getSettingsOrDefaults(db).editor.reviewApprover === "none") return null
  const message = await lastMessage(sessionId)
  if (message !== null && asksUser(message)) return null
  // An older session of the task (a newer one was started since) leaves it alone.
  const newest = listTaskSessions(db).find(
    (entry) =>
      entry.projectId === row.projectId &&
      entry.taskRelPath === row.taskRelPath &&
      entry.taskId === row.taskId,
  )
  if (newest?.sessionId !== sessionId) return null
  const project = db.select().from(projects).where(eq(projects.id, row.projectId)).get()
  if (!project) return null
  const relPath = row.taskRelPath
  const taskId = row.taskId
  for (let attempt = 1; ; attempt += 1) {
    const content = await readFile(join(project.repoPath, relPath), "utf8")
    const task = parseTaskDocument(content, project, relPath).tasks.find(
      (candidate) => candidate.id === taskId,
    )
    if (!task) throw new Error(`Task #id/${taskId} is no longer in ${relPath}`)
    if (task.status === "done" || task.status === "review") return null
    try {
      await updateTask({
        project,
        relPath,
        expectedRevision: taskRevision(content),
        selector: { id: taskId },
        patch: { status: "review" },
      })
      return { sessionId, projectId: project.id, relPath, taskId }
    } catch (error) {
      if (attempt >= REVIEW_WRITE_ATTEMPTS) throw error
    }
  }
}

/** A file the agent's work changed. */
export interface ReviewFile {
  path: string
  change: "added" | "modified" | "deleted" | "renamed"
}

/** What a review shows of a task session's work in its checkout. */
export interface ReviewChanges {
  /** The session's checkout (main checkout or worktree). */
  checkout: string
  /**
   * The checkout's folder inside the project's main checkout ("" for the main
   * checkout itself), or null when it is outside it (a worktree elsewhere).
   */
  checkoutInProject: string | null
  /** The commit the session started from. */
  base: string
  files: ReviewFile[]
  /** New or changed images, PDFs, HTML and reports among {@link files}. */
  artefacts: string[]
  /** `git diff` of the checkout against the base (tracked files), cut at {@link DIFF_LIMIT}. */
  diff: string
  diffTruncated: boolean
  /** The pull request of the checkout's branch, or null with the reason in `prNote`. */
  pr: { number: number; url: string } | null
  prNote: string | null
}

/** Longest full diff sent to the review, in characters. */
const DIFF_LIMIT = 400_000

/** Files a review lists as artefacts: images, PDFs, HTML, and Markdown reports. */
const ARTEFACT = /\.(png|jpe?g|gif|svg|webp|pdf|html?)$/i
const REPORT = /(^|\/)[^/]*report[^/]*\.(md|qmd|ipynb)$/i

/** Whether a changed file is an artefact: an image, a PDF, an HTML page or a report. */
export function isArtefact(path: string): boolean {
  return ARTEFACT.test(path) || REPORT.test(path)
}

const CHANGE_OF_STATUS: Record<string, ReviewFile["change"]> = {
  A: "added",
  M: "modified",
  D: "deleted",
  R: "renamed",
  T: "modified",
  C: "added",
}

/**
 * The files an agent session started for a task changed in its checkout (the
 * main checkout or its worktree) since it started: committed and uncommitted
 * changes of tracked files against the recorded base commit, plus new
 * untracked files. Also the full diff and the branch's pull request (`gh`).
 */
export async function reviewChanges(db: PiLabDatabase, sessionId: string): Promise<ReviewChanges> {
  const { row, checkout } = sessionCheckout(db, sessionId)
  if (!row.taskBaseCommit) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "No start commit was recorded for this session (no Git, or no commit yet).",
    })
  }
  const project = db.select().from(projects).where(eq(projects.id, row.projectId)).get()
  const inProject = project ? relative(project.repoPath, checkout) : ".."
  const checkoutInProject =
    inProject.startsWith("..") || isAbsolute(inProject) ? null : inProject.split(sep).join("/")
  const base = row.taskBaseCommit
  const nameStatus = (await runGit(checkout, ["diff", "--name-status", "-M", base])).stdout
  const files: ReviewFile[] = nameStatus
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [status = "", ...paths] = line.split("\t")
      return {
        path: paths.at(-1) ?? "",
        change: CHANGE_OF_STATUS[status.charAt(0)] ?? "modified",
      }
    })
  const untracked = (await runGit(checkout, ["ls-files", "--others", "--exclude-standard"])).stdout
  for (const path of untracked.split("\n").filter(Boolean)) files.push({ path, change: "added" })
  const fullDiff = (await runGit(checkout, ["diff", "-M", base])).stdout
  const pr = await pullRequest(checkout)
  return {
    checkout,
    checkoutInProject,
    base,
    files,
    artefacts: files
      .filter((file) => file.change !== "deleted" && isArtefact(file.path))
      .map((file) => file.path),
    diff: fullDiff.slice(0, DIFF_LIMIT),
    diffTruncated: fullDiff.length > DIFF_LIMIT,
    pr: pr.pr,
    prNote: pr.note,
  }
}

/** The image `path` (relative to the checkout) of a task session's checkout, as a data URL. */
export async function reviewImage(
  db: PiLabDatabase,
  sessionId: string,
  path: string,
): Promise<string | null> {
  return readProjectImage(sessionCheckout(db, sessionId).checkout, path)
}

/** A task session's database row and its checkout (main checkout or worktree). */
function sessionCheckout(
  db: PiLabDatabase,
  sessionId: string,
): { row: typeof agentSessions.$inferSelect; checkout: string } {
  const row = db.select().from(agentSessions).where(eq(agentSessions.sessionId, sessionId)).get()
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: `No agent session ${sessionId}` })
  if (!row.taskId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This agent session was not started for a task.",
    })
  }
  const workspace = row.workspaceId
    ? db.select().from(workspaces).where(eq(workspaces.id, row.workspaceId)).get()
    : undefined
  if (!workspace) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "The session's checkout is gone (its worktree was removed).",
    })
  }
  return { row, checkout: workspaceWorkingDir(db, workspace) }
}

/** The pull request of the checkout's branch from `gh pr view`, or why there is none. */
async function pullRequest(
  checkout: string,
): Promise<{ pr: { number: number; url: string } | null; note: string | null }> {
  const checkoutProblem = await githubCheckoutProblem(checkout)
  if (checkoutProblem) return { pr: null, note: checkoutProblem }
  try {
    const { stdout } = await execFileAsync("gh", ["pr", "view", "--json", "number,url"], {
      cwd: checkout,
      timeout: 10_000,
      windowsHide: true,
    })
    const parsed = JSON.parse(stdout) as { number: number; url: string }
    return { pr: { number: parsed.number, url: parsed.url }, note: null }
  } catch (error) {
    const failure = error as { code?: string; stderr?: string; message?: string }
    if (failure.code === "ENOENT") return { pr: null, note: "GitHub CLI (gh) not found" }
    const reason = (failure.stderr || failure.message || "").trim().split("\n")[0] ?? ""
    return { pr: null, note: githubSetupMessage(reason) ?? (reason || "No pull request") }
  }
}

/** The pull request of a task's newest agent session. */
export interface TaskPullRequest {
  sessionId: string
  number: number
  url: string
}

/**
 * The pull requests of the task sessions' branches (the newest session of
 * each task), from `gh pr view <branch>` in the project's main checkout. A
 * session on the project's default branch, or whose workspace is gone, has
 * none. Without `gh` the list is empty; a branch with no pull request is left
 * out; another gh failure is logged and that branch left out. One gh call per
 * project and branch.
 */
export async function taskPullRequests(
  db: PiLabDatabase,
  logger: Pick<Console, "warn">,
): Promise<TaskPullRequest[]> {
  const lookups = new Map<string, Promise<{ number: number; url: string } | null | "no-gh">>()
  const found = await Promise.all(
    listTaskSessions(db).map(async (session) => {
      const workspace = session.workspaceId
        ? db.select().from(workspaces).where(eq(workspaces.id, session.workspaceId)).get()
        : undefined
      const project = db.select().from(projects).where(eq(projects.id, session.projectId)).get()
      if (!workspace || !project || workspace.branch === project.defaultBranch) return null
      const key = JSON.stringify([project.repoPath, workspace.branch])
      let lookup = lookups.get(key)
      if (!lookup) {
        lookup = branchPullRequest(project.repoPath, workspace.branch, logger)
        lookups.set(key, lookup)
      }
      const pr = await lookup
      return pr === null || pr === "no-gh" ? null : { sessionId: session.sessionId, ...pr }
    }),
  )
  return found.filter((entry): entry is TaskPullRequest => entry !== null)
}

async function branchPullRequest(
  repoPath: string,
  branch: string,
  logger: Pick<Console, "warn">,
): Promise<{ number: number; url: string } | null | "no-gh"> {
  const result = await execFileAsync("gh", ["pr", "view", branch, "--json", "number,url"], {
    cwd: repoPath,
    timeout: 10_000,
    windowsHide: true,
  }).then(
    ({ stdout }) => ({ ok: true as const, stdout }),
    (error: { code?: string; stderr?: string; message?: string }) => ({
      ok: false as const,
      error,
    }),
  )
  if (result.ok) {
    const parsed = JSON.parse(result.stdout) as { number: number; url: string }
    return { number: parsed.number, url: parsed.url }
  }
  if (result.error.code === "ENOENT") return "no-gh"
  const reason = (result.error.stderr || result.error.message || "").trim()
  if (!/no pull requests? found/i.test(reason)) {
    logger.warn(`[pi-lab] pull request of ${branch} in ${repoPath} not read: ${reason}`)
  }
  return null
}
