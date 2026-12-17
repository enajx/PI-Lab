import { createHash, randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { mkdir, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import {
  getSettingsOrDefaults,
  type PiLabDatabase,
  type Project,
  resolveDataDir,
} from "@pi-lab/local-db"
import type { SpecCheckStrictness } from "@pi-lab/local-db/editor-settings"
import type { AppContext } from "../../context"
import { defaultAgentIdFor, runOneShot } from "./oneShot"

/**
 * The spec check of a TODO item: whether it can be handed to an autonomous
 * agent (`ready`), needs input from the user first (`needs-input`, with the
 * questions to answer), is being checked, or the check `failed` (with why).
 */
export interface TaskCheck {
  state: "checking" | "ready" | "needs-input" | "failed"
  questions: string[]
  error: string | null
  /** When the check ended (ms), or started for `checking`. */
  checkedAt: number
}

/** The text of a TODO item that the check judges. */
export interface CheckedText {
  title: string
  details: string
}

/** Longest a spec check may run. */
const CHECK_TIMEOUT_MS = 300_000

/** Most verdicts kept; the oldest are dropped first. */
const CACHE_LIMIT = 2_000

const STRICTNESS_TEXT: Record<SpecCheckStrictness, string> = {
  lenient:
    "Lenient: pass the item unless its goal is unclear. Ask only about what an agent could not reasonably decide by itself.",
  normal:
    "Normal: each point must be clear from the item or from the project's files. Small details an agent can decide by itself do not fail the item.",
  strict: "Strict: each point must be stated in the item itself.",
}

/** The prompt of the one-shot spec check. */
export function specCheckPrompt(input: {
  title: string
  details: string
  strictness: SpecCheckStrictness
  checklist: string[]
}): string {
  const extra = input.checklist.map((line) => `- ${line}\n`).join("")
  return `You check whether a TODO item is specified well enough to hand to an autonomous coding agent, which will build it without asking questions. Do not change any files and do not start the work.

Checklist:
- Goal: what outcome is wanted.
- Done check: how anyone can verify that it is done.
- Scope: what is part of the work and what is not.
- Inputs: the files, data, links or decisions the work needs.
${extra}
How strict to be: ${STRICTNESS_TEXT[input.strictness]}

You may read the project's files to settle a point yourself. For each point that is not met, write one short question to the user that would settle it.

TODO item:
Title: ${input.title}
Details:
${input.details.trim() || "(none)"}

Reply with only a JSON object and nothing else, either
{"ready": true, "questions": []}
or
{"ready": false, "questions": ["first question", "second question"]}`
}

/**
 * The verdict in a spec check's reply: its last JSON object with a boolean
 * `ready`. Throws when there is none, or when the item is not ready and no
 * question says why.
 */
export function parseSpecVerdict(output: string): { ready: boolean; questions: string[] } {
  const candidates = output.match(/\{[^{}]*\}/g) ?? []
  for (const candidate of candidates.reverse()) {
    let parsed: unknown
    try {
      parsed = JSON.parse(candidate)
    } catch {
      continue
    }
    const verdict = parsed as { ready?: unknown; questions?: unknown }
    if (typeof verdict.ready !== "boolean") continue
    const questions = Array.isArray(verdict.questions)
      ? verdict.questions.filter((question): question is string => typeof question === "string")
      : []
    if (!verdict.ready && questions.length === 0) {
      throw new Error("The check found the item not ready but asked no questions.")
    }
    return { ready: verdict.ready, questions: verdict.ready ? [] : questions }
  }
  throw new Error(`The check gave no verdict: ${output.trim().slice(0, 300) || "(no output)"}`)
}

/** Verdicts by cache key, per data folder (loaded from its file once). */
const caches = new Map<string, Map<string, TaskCheck>>()
/** Checks running now, by cache key. */
const running = new Map<string, Promise<TaskCheck>>()

function cacheFile(): string {
  return join(resolveDataDir(), "task-checks.json")
}

function cache(): Map<string, TaskCheck> {
  const file = cacheFile()
  let entries = caches.get(file)
  if (!entries) {
    entries = existsSync(file)
      ? new Map(Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, TaskCheck>))
      : new Map()
    caches.set(file, entries)
  }
  return entries
}

/** The last save; saves run one after another. */
let saving: Promise<void> = Promise.resolve()

/** Save the verdicts, after any save that runs now. */
function saveCache(): Promise<void> {
  const next = saving.then(writeCache)
  saving = next.catch(() => undefined)
  return next
}

async function writeCache(): Promise<void> {
  const file = cacheFile()
  const entries = cache()
  while (entries.size > CACHE_LIMIT) {
    const oldest = entries.keys().next().value
    if (oldest === undefined) break
    entries.delete(oldest)
  }
  await mkdir(dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  await writeFile(temporary, JSON.stringify(Object.fromEntries(entries)), { mode: 0o600 })
  await rename(temporary, file)
}

/**
 * The key of a verdict: the project, the item's text and the check settings,
 * so a verdict holds until the text or the settings change.
 */
function checkKey(db: PiLabDatabase, projectId: string, text: CheckedText): string {
  const editor = getSettingsOrDefaults(db).editor
  return createHash("sha256")
    .update(
      JSON.stringify([
        projectId,
        text.title.trim(),
        text.details.trim(),
        editor.specCheckStrictness,
        editor.specCheckChecklist,
      ]),
    )
    .digest("hex")
}

/** The verdict kept for this text, `checking` while a check of it runs, or null. */
export function cachedCheck(
  db: PiLabDatabase,
  projectId: string,
  text: CheckedText,
): TaskCheck | null {
  const key = checkKey(db, projectId, text)
  if (running.has(key)) return { state: "checking", questions: [], error: null, checkedAt: 0 }
  return cache().get(key) ?? null
}

/**
 * Check a TODO item's text with a one-shot run of the user's default agent in
 * the project's main checkout. A kept verdict for the same text is returned
 * unless `force`; a check of the same text that runs already is joined. A
 * failed run is kept as a `failed` verdict with its reason.
 */
export function checkTask(
  ctx: AppContext,
  project: Project,
  text: CheckedText,
  force: boolean,
): Promise<TaskCheck> {
  const key = checkKey(ctx.db, project.id, text)
  const inFlight = running.get(key)
  if (inFlight) return inFlight
  const kept = cache().get(key)
  if (kept && !force) return Promise.resolve(kept)
  const editor = getSettingsOrDefaults(ctx.db).editor
  const run = (async (): Promise<TaskCheck> => {
    const verdict = await defaultAgentIdFor(ctx, project)
      .then((agentId) =>
        runOneShot(ctx, {
          agentId,
          prompt: specCheckPrompt({
            title: text.title,
            details: text.details,
            strictness: editor.specCheckStrictness,
            checklist: editor.specCheckChecklist,
          }),
          cwd: project.repoPath,
          metadata: { kind: "task-check", projectId: project.id },
          timeoutMs: CHECK_TIMEOUT_MS,
        }),
      )
      .then(parseSpecVerdict)
      .then(
        (parsed): TaskCheck => ({
          state: parsed.ready ? "ready" : "needs-input",
          questions: parsed.questions,
          error: null,
          checkedAt: Date.now(),
        }),
        (error: unknown): TaskCheck => ({
          state: "failed",
          questions: [],
          error: error instanceof Error ? error.message : String(error),
          checkedAt: Date.now(),
        }),
      )
    const entries = cache()
    entries.delete(key)
    entries.set(key, verdict)
    await saveCache()
    return verdict
  })().finally(() => running.delete(key))
  running.set(key, run)
  return run
}
