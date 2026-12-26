import { createHash } from "node:crypto"
import { constants, type Dirent, fstatSync, lstatSync, readdirSync, type Stats } from "node:fs"
import { open } from "node:fs/promises"
import { basename, isAbsolute, join } from "node:path"
import { setTimeout } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import Database from "better-sqlite3"
import { createAgyTranscriptParser } from "./agyTranscript"
import { createClaudeTranscriptParser } from "./claudeTranscript"
import { createCodexTranscriptParser } from "./codexTranscript"
import { asRecord, asString, jsonObject, type TranscriptEvent } from "./events"
import { OpencodeTranscript } from "./opencodeTranscript"

export interface AgentHomes {
  claude: string | null
  codex: string | null
  agy: string | null
  opencode: string | null
}

/** Metadata retained by the server between preview and copy. Never keep message text here. */
export interface ImportCandidate {
  path: string
  agentId: "claude-code" | "gemini" | "codex" | "opencode"
  conversationId: string
  app: string
  cwd: string | null
  bytes: number
  version: string
  headless: boolean
}

const parsers = {
  "claude-code": createClaudeTranscriptParser,
  codex: createCodexTranscriptParser,
  gemini: createAgyTranscriptParser,
}

type JsonSource = keyof typeof parsers

/** Keep an unfamiliar starter's own label. A shared SDK name cannot identify a specific app. */
function starter(agent: JsonSource, name: string | null, source: unknown) {
  const label = name?.trim()
  const id = label?.toLowerCase()
  if (agent === "gemini") return { app: "agy", headless: false }
  if (agent === "claude-code") {
    if (id === "claude-desktop") return { app: "Claude desktop app", headless: false }
    if (!id || id === "cli" || id === "sdk-cli")
      return { app: "Claude Code", headless: id === "sdk-cli" }
  }
  if (agent === "codex") {
    if (id === "codex desktop")
      return { app: "Codex in the ChatGPT app", headless: source === "exec" }
    if (!id || /^(?:codex(?:[-_]cli(?:_rs)?|[-_]tui|[-_]exec)?|cli)$/.test(id))
      return {
        app: "Codex",
        headless: source === "exec" || id === "codex_exec" || id === "codex-exec",
      }
  }
  return { app: id === "paradev" ? "Paradev" : label || agent, headless: source === "exec" }
}

function version(stat: Stats): string {
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":")
}

/** Some desktop clients store their working folder as a local file URL. */
function workingDirectory(cwd: string | null): string | null {
  if (cwd && isAbsolute(cwd)) return cwd
  if (!cwd?.startsWith("file://")) return null
  try {
    return fileURLToPath(cwd)
  } catch {
    return null
  }
}

/** Read only far enough to identify a main conversation and a non-empty event. */
async function inspect(
  path: string,
  agentId: JsonSource,
  fallback: string,
): Promise<ImportCandidate | null> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || !stat.size) return null
    const parser = parsers[agentId]()
    let conversationId: string | null = null
    let cwd: string | null = null
    let name: string | null = null
    let source: unknown
    let malformed = false
    for await (const line of file.readLines({ autoClose: false, end: stat.size - 1 })) {
      const record = jsonObject(line)
      if (!record) {
        if (line.trim()) malformed = true
        continue
      }
      if (agentId === "codex" && record.type === "session_meta") {
        const meta = asRecord(record.payload)
        conversationId = asString(meta?.id)
        name = asString(meta?.originator)
        cwd = asString(meta?.cwd)
        source = meta?.source
        if (source === "subagent" || asRecord(source)?.subagent != null || meta?.parent_thread_id)
          return null
      } else if (agentId !== "codex") {
        if (record.isSidechain === true) continue
        conversationId ??= asString(record.sessionId)
        cwd ??= asString(record.cwd)
        name ??= asString(record.entrypoint)
      }
      // An orphaned result in a context snapshot is not a conversation on its own.
      if (
        parser
          .parseLine(line)
          .some((event) => event.type !== "turn-end" && event.type !== "tool-result")
      ) {
        const id = conversationId || fallback
        if (!id) return null
        return {
          path,
          agentId,
          conversationId: id,
          bytes: stat.size,
          version: version(stat),
          cwd: workingDirectory(cwd),
          ...starter(agentId, name, source),
        }
      }
    }
    if (malformed) throw new Error("Unreadable conversation.")
    return null
  } finally {
    await file.close()
  }
}

type OpenCodeSession = {
  id: string
  directory?: string
  parent_id?: string
  parentID?: string
  parentId?: string
  title?: string
}

/** Fingerprint just this OpenCode session. Another active chat shares the same database. */
function snapshot(db: Database.Database, session: OpenCodeSession) {
  const hash = createHash("sha256").update(JSON.stringify(session))
  let bytes = 0
  let malformed = false
  for (const query of [
    "SELECT * FROM session_message WHERE session_id=? ORDER BY seq,id",
    `SELECT p.* FROM session_part p JOIN session_message m ON p.message_id=m.id
      WHERE m.session_id=? ORDER BY p.message_id,p.ordinal`,
  ]) {
    for (const row of db.prepare<[string], { data: string }>(query).iterate(session.id)) {
      bytes += Buffer.byteLength(row.data)
      if (!jsonObject(row.data)) malformed = true
      hash.update(JSON.stringify(row))
    }
  }
  return { bytes, version: hash.digest("hex"), malformed }
}

/** Use a read-only connection to the agent's own database, never a client app's database. */
function inspectOpenCode(path: string, found: (file: ImportCandidate) => void): void {
  const db = new Database(path, { readonly: true, fileMustExist: true })
  try {
    const sessions = db.prepare<[], OpenCodeSession>("SELECT * FROM session_v2")
    for (const row of sessions.iterate()) {
      if (!row.id || row.parent_id || row.parentID || row.parentId) continue
      for (const event of new OpencodeTranscript(path, row.id).events(db)) {
        if (event.type === "turn-end" || (event.type === "user" && !event.text.trim())) continue
        const { bytes, version } = snapshot(db, row)
        found({
          path,
          agentId: "opencode",
          conversationId: row.id,
          cwd: workingDirectory(row.directory ?? null),
          app: "OpenCode",
          headless: false,
          bytes,
          version,
        })
        break
      }
    }
  } finally {
    db.close()
  }
}

/** Visit only the agent's transcript layout. Claude's nested subagent folders stay out. */
export async function scanSources(
  homes: AgentHomes,
  found: (candidate: ImportCandidate) => void,
): Promise<number> {
  let unreadable = 0
  function status(path: string) {
    try {
      return lstatSync(path, { throwIfNoEntry: false })
    } catch {
      unreadable++
      return undefined
    }
  }
  function entries(path: string): Dirent[] {
    try {
      return readdirSync(path, { withFileTypes: true })
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) unreadable++
      return []
    }
  }
  function folders(root: string, pattern?: RegExp) {
    if (!status(root)?.isDirectory()) return []
    return entries(root)
      .filter((entry) => entry.isDirectory() && (!pattern || pattern.test(entry.name)))
      .map((entry) => join(root, entry.name))
  }
  async function visit(path: string, agent: JsonSource, id: string) {
    const file = await inspect(path, agent, id).catch(() => {
      unreadable++
      return null
    })
    if (file) found(file)
  }
  for (const folder of homes.claude ? folders(join(homes.claude, "projects")) : []) {
    for (const file of entries(folder)) {
      if (file.isFile() && file.name.endsWith(".jsonl") && !file.name.startsWith("agent-"))
        await visit(join(folder, file.name), "claude-code", basename(file.name, ".jsonl"))
    }
  }
  const days = homes.codex
    ? folders(join(homes.codex, "sessions"), /^\d{4}$/)
        .flatMap((year) => folders(year, /^\d{2}$/))
        .flatMap((month) => folders(month, /^\d{2}$/))
    : []
  for (const day of days) {
    for (const file of entries(day)) {
      if (!file.isFile() || !file.name.startsWith("rollout-") || !file.name.endsWith(".jsonl"))
        continue
      const fallback = /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-(.+)\.jsonl$/.exec(file.name)?.[1]
      await visit(join(day, file.name), "codex", fallback ?? "")
    }
  }
  const agy = homes.agy && join(homes.agy, "antigravity-cli")
  for (const brain of agy && status(agy)?.isDirectory() ? folders(join(agy, "brain")) : []) {
    const system = join(brain, ".system_generated")
    const logs = join(system, "logs")
    if (!status(system)?.isDirectory() || !status(logs)?.isDirectory()) continue
    const path = join(logs, "transcript.jsonl")
    if (status(path)?.isFile()) await visit(path, "gemini", basename(brain))
  }
  if (homes.opencode && status(homes.opencode)?.isFile()) {
    try {
      inspectOpenCode(homes.opencode, found)
    } catch {
      unreadable++
    }
  }
  return unreadable
}

/** Open and verify one read snapshot. Only failures in the source are recoverable here. */
function openCodeSnapshot(file: ImportCandidate) {
  let db: Database.Database | undefined
  try {
    db = new Database(file.path, { readonly: true, fileMustExist: true })
    db.exec("BEGIN")
    const row = db
      .prepare<[string], OpenCodeSession>("SELECT * FROM session_v2 WHERE id=?")
      .get(file.conversationId)
    const current = row && snapshot(db, row)
    if (!row || !current || current.version !== file.version) {
      db.close()
      return null
    }
    return { db, title: row.title ?? null, malformed: current.malformed }
  } catch {
    db?.close()
    return "unreadable" as const
  }
}

/** Recheck each batch before saving it. A file edited after preview cannot add unseen turns. */
export async function readSource(
  file: ImportCandidate,
  save: (events: TranscriptEvent[]) => void,
): Promise<{ title: string | null; malformed: boolean } | null> {
  let batch: TranscriptEvent[] = []
  let bytes = 0
  let fd: number | null = null
  function flush(): boolean {
    if (fd !== null && version(fstatSync(fd)) !== file.version) return false
    if (batch.length) save(batch)
    batch = []
    bytes = 0
    return true
  }
  async function add(event: TranscriptEvent): Promise<boolean> {
    batch.push(event)
    bytes +=
      event.type === "tool-call"
        ? JSON.stringify(event.input ?? null).length
        : "text" in event
          ? event.text.length
          : 0
    if (batch.length < 100 && bytes < 256 * 1024) return true
    if (!flush()) return false
    // Let the live recorder take the SQLite write lock between batches.
    await setTimeout(1)
    return true
  }
  if (file.agentId === "opencode") {
    if (!lstatSync(file.path, { throwIfNoEntry: false })?.isFile()) return null
    const checked = openCodeSnapshot(file)
    if (!checked) return null
    if (checked === "unreadable") return { title: null, malformed: true }
    try {
      const transcript = new OpencodeTranscript(file.path, file.conversationId)
      for (const event of transcript.events(checked.db)) await add(event)
      flush()
      return { title: checked.title, malformed: checked.malformed }
    } finally {
      checked.db.close()
    }
  }
  const handle = await open(
    file.path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    fd = handle.fd
    if (version(await handle.stat()) !== file.version) return null
    const parser = parsers[file.agentId]()
    let malformed = false
    for await (const line of handle.readLines({ autoClose: false, end: file.bytes - 1 })) {
      const events = parser.parseLine(line)
      if (!events.length && line.trim() && !jsonObject(line)) malformed = true
      for (const event of events) if (!(await add(event))) return null
    }
    if (!flush()) return null
    return { title: parser.title ?? null, malformed }
  } finally {
    await handle.close()
  }
}
