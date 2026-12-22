import { existsSync, realpathSync } from "node:fs"
import { dirname, isAbsolute, relative, resolve, sep } from "node:path"
import { registerChatSearch } from "@pi-lab/local-db"
import Database from "better-sqlite3"
import type { ChatImportPreview, ChatImportResult } from "../../shared/clientApi"
import { type ChatOrigin, exclusionPath, saveEvents } from "./chatStore"
import { type AgentHomes, type ImportCandidate, readSource, scanSources } from "./importSources"

export type { ImportCandidate }

interface Session {
  agentId: string
  conversationId: string
}
interface ProjectRoot {
  root: string
  projectId: string
  projectPath: string
}

interface ImportContext {
  database: string
  sessions: Session[]
}
interface Scan extends ImportContext {
  op: "preview"
  homes: AgentHomes
}
interface Copy extends ImportContext {
  op: "copy"
  roots: ProjectRoot[]
  files: ImportCandidate[]
  limitToolOutput: boolean
}
export type ChatImportJob = Scan | Copy
export type ImportSelection = Omit<ChatImportPreview, "token"> & { files: ImportCandidate[] }

/** A checkout may still exist after the subfolder where the agent ran was deleted. */
function canonical(folder: string): string {
  let parent = resolve(folder)
  while (!existsSync(parent) && dirname(parent) !== parent) parent = dirname(parent)
  return resolve(realpathSync(parent), relative(parent, folder))
}

/** Match the nearest project or worktree, keeping the project's original database path. */
function projectOf(roots: ProjectRoot[], cwd: string | null) {
  if (!cwd || !isAbsolute(cwd)) return null
  const folder = canonical(cwd)
  return roots.find(({ root }) => {
    const path = relative(root, folder)
    return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`)
  })
}

/** Fold duplicate files into one conversation, keeping counts and source sizes on the server. */
function selection(files: ImportCandidate[], unreadable: number): ImportSelection {
  const sources = new Map<string, ChatImportPreview["sources"][number]>()
  for (const file of files) {
    const source = sources.get(file.app) ?? {
      app: file.app,
      count: 0,
      bytes: 0,
      headlessCount: 0,
      headlessBytes: 0,
    }
    if (file.headless) {
      source.headlessCount++
      source.headlessBytes += file.bytes
    } else {
      source.count++
      source.bytes += file.bytes
    }
    sources.set(file.app, source)
  }
  return {
    files,
    unreadable,
    sources: [...sources.values()].sort((a, b) => a.app.localeCompare(b.app)),
  }
}

/** A bounded batch releases SQLite's write lock between groups of messages. */
async function copyFile(
  db: Database.Database,
  job: Copy,
  file: ImportCandidate,
): Promise<keyof ChatImportResult> {
  const project = projectOf(job.roots, file.cwd)
  const origin: ChatOrigin = {
    agentId: file.agentId,
    conversationId: file.conversationId,
    transcriptPath: file.agentId === "opencode" ? `${file.path}#${file.conversationId}` : file.path,
    source: "import",
    sourceApp: file.app,
    workingDir: file.cwd,
    sessionId: null,
    taskId: null,
    taskRelPath: null,
    projectPath: project?.projectPath ?? "",
    projectId: project?.projectId ?? null,
    limitToolOutput: job.limitToolOutput,
  }
  const result = await readSource(file, (batch) => saveEvents(db, origin, batch))
  if (!result) return "skipped"
  // Setup may have imported the conversation before its project was added. Keep a
  // project chosen when resuming, including one that has since been removed.
  if (project)
    db.prepare(`UPDATE chats SET project_id=?,project_path=? WHERE agent_id=? AND conversation_id=?
      AND source='import' AND project_path='' AND NOT EXISTS
      (SELECT 1 FROM chat_sessions WHERE chat_id=chats.id)`).run(
      project.projectId,
      project.projectPath,
      file.agentId,
      file.conversationId,
    )
  const title = result.title?.trim()
  if (title)
    db.prepare(
      "UPDATE chats SET title=? WHERE agent_id=? AND conversation_id=? AND source='import'",
    ).run(title, file.agentId, file.conversationId)
  if (result.malformed) return "unreadable"
  return db
    .prepare("SELECT 1 FROM chats WHERE agent_id=? AND conversation_id=? AND source='import'")
    .get(file.agentId, file.conversationId)
    ? "imported"
    : "skipped"
}

/** Only the worker opens an additional connection. No schema changes during a scan or copy. */
export function runChatImport(job: Scan): Promise<ImportSelection>
export function runChatImport(job: Copy): Promise<ChatImportResult>
export function runChatImport(job: ChatImportJob): Promise<ImportSelection | ChatImportResult>
export async function runChatImport(
  job: ChatImportJob,
): Promise<ImportSelection | ChatImportResult> {
  const db = new Database(job.database, { fileMustExist: true, readonly: job.op === "preview" })
  try {
    const key = ({ agentId, conversationId }: Session) => JSON.stringify([agentId, conversationId])
    const known = new Set(job.sessions.map(key))
    const blocked =
      db.prepare(`SELECT 1 FROM deleted_chats WHERE agent_id=@agentId AND conversation_id=@conversationId
      UNION ALL SELECT 1 FROM chats WHERE agent_id=@agentId AND conversation_id=@conversationId AND source!='import'`)
    const excluded = (session: Session) =>
      known.has(key(session)) ||
      !!blocked.get(session) ||
      existsSync(exclusionPath(db.name, session.agentId, session.conversationId))
    if (job.op === "preview") {
      const candidates = new Map<string, ImportCandidate>()
      const unreadable = await scanSources(job.homes, (file) => {
        if (!excluded(file)) candidates.set(key(file), file)
      })
      return selection([...candidates.values()], unreadable)
    }
    db.pragma("foreign_keys=ON")
    db.pragma("synchronous=NORMAL")
    registerChatSearch(db)
    const result: ChatImportResult = { imported: 0, skipped: 0, unreadable: 0 }
    job.roots = job.roots
      .map((row) => ({ ...row, root: canonical(row.root) }))
      .sort((a, b) => b.root.length - a.root.length)
    for (const file of job.files) {
      if (excluded(file)) {
        result.skipped++
        continue
      }
      try {
        result[await copyFile(db, job, file)]++
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          /^(ENOENT|EACCES|EPERM|ELOOP|ENOTDIR|EISDIR)$/.test(String(error.code))
        )
          result.unreadable++
        else throw error
      }
    }
    return result
  } finally {
    db.close()
  }
}
