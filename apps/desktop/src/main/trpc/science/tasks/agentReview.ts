import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { getSettingsOrDefaults, type Project, projects } from "@pi-lab/local-db"
import { eq } from "drizzle-orm"
import type { AppContext } from "../../context"
import { parseTaskDocument, taskRevision } from "./markdown"
import type { ScienceTask, TaskStatus } from "./model"
import { defaultAgentIdFor, runOneShot } from "./oneShot"
import { reviewChanges } from "./review"
import { updateTask } from "./store"

/** A task an agent session just put in review. */
export interface ReviewTarget {
  sessionId: string
  projectId: string
  relPath: string
  taskId: string
}

/** What the agent reviewers need of a session's chat. */
export interface ReviewChat {
  /** Type text into the session and press Enter; returns the chat's send status ("sent" when it went in). */
  send: (sessionId: string, text: string) => Promise<string>
  /** The agent's last text message, from its transcript. */
  lastMessage: (sessionId: string) => Promise<string | null>
}

/** A reviewer's verdict. */
interface Verdict {
  approve: boolean
  note: string
}

/** How many times an agent reviewer may send one session's work back before the user reviews it. */
const MAX_SEND_BACKS = 3

/** Longest diff given to a reviewer run, in characters. */
const REVIEW_DIFF_LIMIT = 100_000

/** Longest a reviewer run may take. */
const REVIEW_TIMEOUT_MS = 600_000

/** Attempts at a write when another write changed the TODO file meanwhile. */
const WRITE_ATTEMPTS = 3

const SELF = "the agent that did the work"
const OTHER = "another agent"

/** The local date as YYYY-MM-DD, as the user's review notes have it. */
function localDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${date.getFullYear()}-${month}-${day}`
}

/** The message that asks the session that did the work to review it (one line). */
export function selfReviewPrompt(task: ScienceTask, todoPath: string): string {
  return `PI Lab review: check your work against the TODO item "${task.title}" and its details in ${todoPath}, including its done check. Do not start new work. End your reply with one line: VERDICT: APPROVE, or VERDICT: SEND BACK: <what is missing>.`
}

/** The verdict line in the session's reply, or null when it has none. */
export function parseSelfVerdict(message: string): Verdict | null {
  const lines = message.split("\n").reverse()
  for (const line of lines) {
    const match = /VERDICT:\s*(APPROVE|SEND BACK)\b:?\s*(.*)$/i.exec(line)
    if (!match) continue
    const approve = match[1]?.toUpperCase() === "APPROVE"
    const note = (match[2] ?? "").trim()
    return { approve, note: approve || note ? note : "No note given." }
  }
  return null
}

/** The prompt of the one-shot reviewer run. */
export function reviewerPrompt(input: {
  task: ScienceTask
  summary: string | null
  files: string[]
  diff: string
}): string {
  return `You review an agent's work on a TODO item. Do not change any files.

TODO item:
Title: ${input.task.title}
Details:
${input.task.details.trim() || "(none)"}

The agent's summary of its work:
${input.summary?.trim() || "(none)"}

Files the agent changed:
${input.files.join("\n") || "(none)"}

Diff of the tracked files (may be cut):
${input.diff || "(none)"}

You may read the files in this checkout. Judge whether the work does what the item asks and meets its done check.

Reply with only a JSON object and nothing else, either
{"approve": true, "note": "a short reason"}
or
{"approve": false, "note": "what is missing or wrong"}`
}

/** The verdict in a reviewer run's reply: its last JSON object with a boolean `approve`. */
export function parseReviewerVerdict(output: string): Verdict {
  const candidates = output.match(/\{[^{}]*\}/g) ?? []
  for (const candidate of candidates.reverse()) {
    let parsed: unknown
    try {
      parsed = JSON.parse(candidate)
    } catch {
      continue
    }
    const verdict = parsed as { approve?: unknown; note?: unknown }
    if (typeof verdict.approve !== "boolean") continue
    const note = typeof verdict.note === "string" ? verdict.note.trim() : ""
    if (!verdict.approve && !note) throw new Error("The reviewer sent the work back with no note.")
    return { approve: verdict.approve, note }
  }
  throw new Error(`The reviewer gave no verdict: ${output.trim().slice(0, 300) || "(no output)"}`)
}

/**
 * The agent approvers of Settings > Review. After an agent session's turn puts
 * its task in review: with "agent", the same session is asked to check its work
 * against the item and answer APPROVE or SEND BACK, read at the end of its next
 * turn; with "other-agent", a one-shot reviewer run (the agent chosen in
 * Settings, else the user's default agent) reads the item, the diff and the
 * summary. Approve marks the task done with `#review/approved`; send back
 * marks it WIP with `#review/changes`, and the note goes into the details and
 * to the session. Each verdict, or why there is none, is a "Review (date,
 * who): …" line in the task's details. When there is no verdict, or the work
 * was sent back {@link MAX_SEND_BACKS} times, the task stays in review for the
 * user, who can always overrule from the Review.
 */
export class AgentReviewer {
  readonly #options: {
    context: () => AppContext
    chat: ReviewChat
    logger: Pick<Console, "warn">
  }
  /** Sessions asked to review their own work, until their answer is read. */
  readonly #asked = new Map<string, ReviewTarget>()
  /** Send-backs per session. */
  readonly #sendBacks = new Map<string, number>()

  constructor(options: {
    context: () => AppContext
    chat: ReviewChat
    logger: Pick<Console, "warn">
  }) {
    this.#options = options
  }

  /** Whether the session's next end of turn is its answer to a review question. */
  isAsked(sessionId: string): boolean {
    return this.#asked.has(sessionId)
  }

  /** Forget a session that exited. */
  forget(sessionId: string): void {
    this.#asked.delete(sessionId)
    this.#sendBacks.delete(sessionId)
  }

  /** A session's turn put its task in review: start the review of the approver in Settings. */
  async afterReview(target: ReviewTarget): Promise<void> {
    const ctx = this.#options.context()
    const approver = getSettingsOrDefaults(ctx.db).editor.reviewApprover
    if (approver !== "agent" && approver !== "other-agent") return
    const who = approver === "agent" ? SELF : OTHER
    if ((this.#sendBacks.get(target.sessionId) ?? 0) >= MAX_SEND_BACKS) {
      await this.#note(
        target,
        who,
        `sent the work back ${MAX_SEND_BACKS} times. Waiting for your review.`,
      )
      return
    }
    const { project, task } = await this.#read(target)
    if (approver === "agent") {
      // Marked before the send: the agent may answer before the send returns.
      this.#asked.set(target.sessionId, target)
      const status = await this.#options.chat.send(
        target.sessionId,
        selfReviewPrompt(task, join(project.repoPath, target.relPath)),
      )
      if (status !== "sent") {
        this.#asked.delete(target.sessionId)
        await this.#note(
          target,
          who,
          `the agent could not be asked (${status}). Waiting for your review.`,
        )
      }
      return
    }
    const verdict = await this.#runReviewer(ctx, project, task, target).catch(
      (error: unknown) => error as Error,
    )
    if (verdict instanceof Error) {
      await this.#note(
        target,
        who,
        `the review failed (${verdict.message}). Waiting for your review.`,
      )
      return
    }
    await this.#apply(target, verdict, who)
  }

  /** The session asked to review its own work ended its turn: read and apply its verdict. */
  async afterSelfReview(sessionId: string): Promise<void> {
    const target = this.#asked.get(sessionId)
    if (!target) return
    this.#asked.delete(sessionId)
    const message = await this.#options.chat.lastMessage(sessionId)
    const verdict = message === null ? null : parseSelfVerdict(message)
    if (!verdict) {
      await this.#note(target, SELF, "no verdict in its reply. Waiting for your review.")
      return
    }
    await this.#apply(target, verdict, SELF)
  }

  async #runReviewer(
    ctx: AppContext,
    project: Project,
    task: ScienceTask,
    target: ReviewTarget,
  ): Promise<Verdict> {
    const changes = await reviewChanges(ctx.db, target.sessionId)
    const summary = await this.#options.chat.lastMessage(target.sessionId)
    const chosen = getSettingsOrDefaults(ctx.db).editor.reviewerAgentId
    const agentId = chosen || (await defaultAgentIdFor(ctx, project))
    const output = await runOneShot(ctx, {
      agentId,
      prompt: reviewerPrompt({
        task,
        summary,
        files: changes.files.map((file) => `${file.change}: ${file.path}`),
        diff: changes.diff.slice(0, REVIEW_DIFF_LIMIT),
      }),
      cwd: changes.checkout,
      metadata: { kind: "task-review", projectId: project.id, sessionId: target.sessionId },
      timeoutMs: REVIEW_TIMEOUT_MS,
    })
    return parseReviewerVerdict(output)
  }

  async #apply(target: ReviewTarget, verdict: Verdict, who: string): Promise<void> {
    const line = `Review (${localDate(new Date())}, ${who}): ${
      verdict.approve ? `Approved.${verdict.note ? ` ${verdict.note}` : ""}` : verdict.note
    }`
    const status: TaskStatus = verdict.approve ? "done" : "wip"
    await this.#write(target, (task) => ({
      status,
      review: verdict.approve ? "approved" : "changes",
      details: withLine(task.details, line),
    }))
    if (verdict.approve) return
    this.#sendBacks.set(target.sessionId, (this.#sendBacks.get(target.sessionId) ?? 0) + 1)
    const sent = await this.#options.chat.send(target.sessionId, `Review: ${verdict.note}`)
    if (sent !== "sent") {
      await this.#note(target, who, `the note was not sent to the agent (${sent}).`)
    }
  }

  /** Add a "Review (date, who): text" line to the task's details. */
  async #note(target: ReviewTarget, who: string, text: string): Promise<void> {
    const line = `Review (${localDate(new Date())}, ${who}): ${text}`
    await this.#write(target, (task) => ({ details: withLine(task.details, line) }))
  }

  async #read(
    target: ReviewTarget,
  ): Promise<{ project: Project; task: ScienceTask; content: string }> {
    const ctx = this.#options.context()
    const project = ctx.db.select().from(projects).where(eq(projects.id, target.projectId)).get()
    if (!project) throw new Error(`No project ${target.projectId}`)
    const content = await readFile(join(project.repoPath, target.relPath), "utf8")
    const task = parseTaskDocument(content, project, target.relPath).tasks.find(
      (candidate) => candidate.id === target.taskId,
    )
    if (!task) throw new Error(`Task #id/${target.taskId} is no longer in ${target.relPath}`)
    return { project, task, content }
  }

  async #write(
    target: ReviewTarget,
    patch: (task: ScienceTask) => Partial<Pick<ScienceTask, "status" | "review" | "details">>,
  ): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      const { project, task, content } = await this.#read(target)
      try {
        await updateTask({
          project,
          relPath: target.relPath,
          expectedRevision: taskRevision(content),
          selector: { id: target.taskId },
          patch: patch(task),
        })
        return
      } catch (error) {
        if (attempt >= WRITE_ATTEMPTS) throw error
      }
    }
  }
}

function withLine(details: string, line: string): string {
  return details.trim() ? `${details.replace(/\n+$/, "")}\n${line}` : line
}
