import { execFile } from "node:child_process"
import { readdir, realpath, stat } from "node:fs/promises"
import { join, matchesGlob, relative } from "node:path"
import { promisify } from "node:util"
import type { PiLabDatabase, Project } from "@pi-lab/local-db"
import { sql } from "drizzle-orm"
import { z } from "zod"
import type { EventDetails, Trigger } from "../../shared/triggers"
import { resolveInsideDir } from "../trpc/files/files"
import { routinePapers } from "../trpc/science/library/library"
import { listProjectTasks } from "../trpc/science/tasks/store"
import { experimentEvents } from "./experimentEvents"

type Snapshot = Record<string, EventDetails>

/** A snapshot is complete or throws. Never drop the last good baseline on a failed check. */
export async function observe(
  db: PiLabDatabase,
  project: Project,
  trigger: Trigger,
  environment: NodeJS.ProcessEnv,
  previous: Record<string, string>,
  onWarning?: (message: string, jobKey?: string) => void,
  onIssueCursor?: (id: string) => void,
): Promise<Snapshot> {
  const { source, watch, pattern } = trigger
  const env =
    process.env.PI_LAB_TEST_MODE === "1" ? { ...environment, ...process.env } : environment
  const events: Snapshot = {}
  switch (source) {
    case "time":
      break
    case "experiment":
      return experimentEvents(db, project, watch, pattern, env, onWarning)
    case "file": {
      const root = await realpath(project.repoPath)
      const folder = !watch || watch === "." ? root : await realpath(resolveInsideDir(root, watch))
      if (folder !== root) resolveInsideDir(root, relative(root, folder))
      async function visit(dir: string): Promise<void> {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const absolute = join(dir, entry.name)
          if (entry.isDirectory() && entry.name !== ".git" && pattern.includes("/"))
            await visit(absolute)
          if (!entry.isFile() || !matchesGlob(relative(folder, absolute), pattern || "*")) continue
          const path = relative(root, absolute)
          const info = await stat(absolute)
          events[`file:${path}:${info.ino}:${info.birthtimeMs}`] = {
            title: entry.name,
            path,
          }
        }
      }
      await visit(folder)
      break
    }
    case "task": {
      const listing = await listProjectTasks([project])
      const source = listing.sources[0]
      if (source?.state === "error" || source?.state === "ambiguous")
        throw Error(source.error ?? "Select a TODO file in Tasks.")
      for (const task of listing.tasks) {
        const id = task.id ?? task.title
        let n = 0
        while (events[`task:${id}:${n}`]) n++
        events[`task:${id}:${n}`] = {
          title: task.title,
          status: task.status,
          path: task.relPath,
          id: task.id ?? "",
        }
      }
      break
    }
    case "agent": {
      const rows = db.all<{ sessionId: string; agentId: string; finished: number }>(sql`
 SELECT s.session_id AS sessionId, s.agent_id AS agentId, t.finished_at AS finished
 FROM routine_turns t JOIN agent_sessions s ON s.session_id = t.session_id
 WHERE s.project_id=${project.id} AND s.origin <> 'routine'
 UNION ALL
 SELECT session_id, agent_id, exited_at FROM agent_sessions s
 WHERE s.project_id=${project.id} AND origin <> 'routine' AND state='exited'
 AND (end_reason IS NULL OR end_reason='exited') AND exited_at IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM routine_turns WHERE session_id=s.session_id)
 ORDER BY finished`)
      for (const row of rows) {
        if (watch && watch !== row.agentId) continue
        events[`agent:${row.sessionId}:${row.finished}`] = {
          title: `${row.agentId} finished`,
          agentId: row.agentId,
          sessionId: row.sessionId,
          finishedAt: String(row.finished),
        }
      }
      break
    }
    case "zotero": {
      for (const paper of await routinePapers(db, watch)) {
        events[`paper:${paper.id}`] = {
          title: paper.title,
          id: paper.id,
          doi: paper.doi ?? "",
          url: paper.url ?? "",
          collection: watch,
          authors: paper.authors.join(", "),
        }
      }
      break
    }
    case "label":
    case "ci":
      return githubEvents(watch, source, pattern, env, previous, onIssueCursor)
  }
  return events
}

const issueEvent = z.object({
  id: z.number(),
  event: z.string(),
  issue: z
    .object({
      number: z.number(),
      title: z.string(),
      html_url: z.string().optional(),
      pull_request: z.unknown().optional(),
    })
    .nullish(),
  label: z.object({ name: z.string() }).nullish(),
})
const workflow = z.object({
  id: z.number(),
  run_attempt: z.number().optional(),
  name: z.string().nullable(),
  conclusion: z.string().nullable(),
  html_url: z.string().optional(),
  head_branch: z.string().nullable().optional(),
})

/** Issue events preserve label removals and reapplications. Run attempts distinguish retries. */
async function githubEvents(
  repo: string,
  source: "label" | "ci",
  pattern: string,
  env: NodeJS.ProcessEnv,
  previous: Record<string, string>,
  onIssueCursor?: (id: string) => void,
): Promise<Snapshot> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.split("/").some((part) => /^\.+$/.test(part)))
    throw Error("Enter the GitHub repository as owner/repo.")
  const path =
    source === "label" ? "issues/events?per_page=100" : "actions/runs?status=failure&per_page=100"
  const events: Snapshot = {}
  for (let page = 1; page <= 10; page++) {
    const { stdout } = await promisify(execFile)(
      "gh",
      ["api", `repos/${repo}/${path}&page=${page}`],
      { env, timeout: 30000, maxBuffer: 16 * 1024 * 1024 },
    )
    const data: unknown = JSON.parse(stdout)
    let size = 0
    if (source === "label") {
      const rows = z
        .array(issueEvent)
        .parse(Array.isArray(data) && Array.isArray(data[0]) ? data[0] : data)
      size = rows.length
      // Anchor on the newest issue event even when no labels match on this page.
      if (page === 1) onIssueCursor?.(String(rows[0]?.id ?? ""))
      for (const { event, label, issue, id } of rows) {
        if (String(id) === previous.issueCursor) return events
        if (
          event !== "labeled" ||
          !label ||
          !issue ||
          issue.pull_request ||
          (pattern && pattern !== label.name)
        )
          continue
        events[`label:${id}`] = {
          title: issue.title,
          number: String(issue.number),
          label: label.name,
          url: issue.html_url ?? "",
          repo,
        }
      }
    } else {
      const { workflow_runs } = z
        .object({ workflow_runs: z.array(workflow) })
        .parse(Array.isArray(data) ? data[0] : data)
      size = workflow_runs.length
      for (const run of workflow_runs) {
        if (run.conclusion !== "failure") continue
        events[`ci:${run.id}:${run.run_attempt ?? 1}`] = {
          title: run.name ?? "CI failed",
          id: String(run.id),
          url: run.html_url ?? "",
          branch: run.head_branch ?? "",
          repo,
          status: "failed",
        }
      }
    }
    // GitHub returns newest first. Keep one page at baseline and at most 1,000 events during catch-up.
    if (
      size < 100 ||
      Object.keys(previous).length === 0 ||
      Object.keys(events).some((key) => key in previous)
    )
      break
  }
  return events
}
