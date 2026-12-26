import { existsSync } from "node:fs"
import { readdir, readFile, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { agentSessions } from "@pi-lab/local-db"
import Database from "better-sqlite3"
import { and, eq, ne } from "drizzle-orm"
import type { Subagent } from "../../../shared/subagents"
import { agyTranscriptPath } from "../../chat/agyHooks"
import { completedAgyCalls } from "../../chat/agyTranscript"
import { asRecord, asString, jsonObject } from "../../chat/events"
import type { AppContext } from "../context"

type Child = Pick<Subagent, "name" | "status" | "model" | "persistent" | "savedHistory"> & {
  conversationId: string
  transcriptPath: string | null
}
type SubagentRecord = Subagent &
  Child & { agentId: string; root: string; parentConversationId: string }
type Children = (parent: string) => Promise<Child[]>
const safeId = /^[a-zA-Z0-9_-]+$/

/** A missing transcript is normal while an agent starts. */
function unavailable(error: NodeJS.ErrnoException): null {
  if (error.code !== "ENOENT") console.warn("Subagent lookup failed", error.code ?? error.name)
  return null
}

/** Nested Claude agents have sibling files. Only metadata identifies their parents. */
async function claudeChildren(home: string, root: string): Promise<Children> {
  const children = new Map<string, Child[]>()
  const projects = join(home, "projects")
  for (const project of (await readdir(projects).catch(unavailable)) ?? []) {
    const dir = join(projects, project, root, "subagents")
    if (!existsSync(dir)) continue
    for (const file of (await readdir(dir).catch(unavailable)) ?? []) {
      const id = /^agent-([a-zA-Z0-9_-]+)\.meta\.json$/.exec(file)?.[1]
      if (!id) continue
      const meta = await readFile(join(dir, file), "utf8").then(jsonObject).catch(unavailable)
      if (!meta) continue
      const parent = asString(meta.parentAgentId) ?? (meta.spawnDepth === 1 ? root : null)
      if (!parent) continue
      const rows = children.get(parent) ?? []
      rows.push({
        conversationId: id,
        transcriptPath: join(dir, `agent-${id}.jsonl`),
        name: asString(meta.description) || asString(meta.agentType) || id,
        model: asString(meta.model) ?? undefined,
        persistent: typeof meta.persistent === "boolean" ? meta.persistent : undefined,
        status: meta.finished === true ? "idle" : meta.finished === false ? "working" : "unknown",
      })
      children.set(parent, rows)
    }
    break
  }
  return async (parent) => children.get(parent) ?? []
}

/** OpenCode stores child links and history in SQLite. A fork is not a spawn. */
function opencodeChildren(path: string, root: string): Children {
  const children = new Map<string, Child[]>()
  if (existsSync(path)) {
    const db = new Database(path, { readonly: true, fileMustExist: true, timeout: 100 })
    try {
      const columns = db.pragma("table_info(session_v2)") as { name: string }[]
      if (!columns.some((c) => c.name === "parent_id")) return async () => []
      const rows = db
        .prepare<
          [string],
          { id: string; parent_id: string; title?: string; model?: string; saved: number }
        >(`
        WITH RECURSIVE tree(id) AS (
          SELECT id FROM session_v2 WHERE parent_id=?
          UNION
          SELECT s.id FROM session_v2 s JOIN tree ON s.parent_id=tree.id
        )
        SELECT s.*, EXISTS(SELECT 1 FROM session_message WHERE session_id=s.id) AS saved
        FROM tree JOIN session_v2 s ON tree.id=s.id`)
        .all(root)
      for (const row of rows) {
        if (!safeId.test(row.id)) continue
        const list = children.get(row.parent_id) ?? []
        list.push({
          conversationId: row.id,
          transcriptPath: path,
          name: row.title || row.id.slice(0, 12),
          model: row.model ? (asString(jsonObject(row.model)?.id) ?? undefined) : undefined,
          status: "unknown",
          savedHistory: !!row.saved,
        })
        children.set(row.parent_id, list)
      }
    } finally {
      db.close()
    }
  }
  return async (parent) => children.get(parent) ?? []
}

/** Use the spawn table only. Messages and waits can target unrelated threads. */
function codexChildren(home: string, root: string): Children {
  const children = new Map<string, Child[]>()
  const path = join(home, "state_5.sqlite")
  if (existsSync(path)) {
    const db = new Database(path, { readonly: true, fileMustExist: true, timeout: 100 })
    try {
      const rows = db
        .prepare(`WITH RECURSIVE edges(parent,id,status) AS (
 SELECT parent_thread_id,child_thread_id,status FROM thread_spawn_edges WHERE parent_thread_id=?
 UNION
 SELECT e.parent_thread_id,e.child_thread_id,e.status FROM thread_spawn_edges e JOIN edges ON e.parent_thread_id=edges.id
 ) SELECT edges.*,t.agent_nickname,t.model,t.rollout_path FROM edges LEFT JOIN threads t ON t.id=edges.id`)
        .all(root) as {
        parent: string
        id: string
        status: string
        agent_nickname: string | null
        model: string | null
        rollout_path: string | null
      }[]
      for (const row of rows) {
        const list = children.get(row.parent) ?? []
        list.push({
          conversationId: row.id,
          transcriptPath: row.rollout_path,
          name: row.agent_nickname || row.id.slice(0, 12),
          model: row.model ?? undefined,
          status: row.status === "closed" ? "idle" : "unknown",
        })
        children.set(row.parent, list)
      }
    } finally {
      db.close()
    }
  }
  return async (parent) => children.get(parent) ?? []
}

/** Pair agy tool calls with their recorded results. A definition alone creates no child. */
async function agyChildren(home: string, parent: string): Promise<Child[]> {
  const text = await readFile(agyTranscriptPath(home, parent), "utf8").catch(unavailable)
  if (!text) return []
  const children: Child[] = []
  for (const call of completedAgyCalls(text.split("\n"))) {
    const result = call.text.replace(/^(?:(?:Created|Completed) At:[^\n]*\n)+/, "")
    const swarm = call.name === "swarm" ? jsonObject(result) : null
    const id =
      swarm?.status === "added"
        ? asString(swarm.conversation_id)
        : call.name === "invoke_subagent"
          ? /^Created the following subagent:\s*\{\s*"conversationId":\s*"([\w-]+)"/.exec(
              result,
            )?.[1]
          : null
    if (!id || !safeId.test(id)) continue
    const role = asString(asRecord(call.input)?.TypeName)?.replace(/^"|"$/g, "")
    children.push({
      conversationId: id,
      transcriptPath: agyTranscriptPath(home, id),
      name: asString(swarm?.name) || role || id.slice(0, 12),
      model: asString(swarm?.model) ?? undefined,
      persistent: typeof swarm?.persistent === "boolean" ? swarm.persistent : undefined,
      status: "unknown",
    })
  }
  return children
}

/** Walk from known project sessions so orphaned, repeated and cyclic edges cannot add rows. */
export async function subagentRecords(
  ctx: AppContext,
  projectId: string,
): Promise<SubagentRecord[]> {
  const environment = await ctx.getAgentLaunchEnvironment()
  const home = environment.HOME || homedir()
  const sessions = ctx.db
    .select()
    .from(agentSessions)
    .where(and(eq(agentSessions.projectId, projectId), ne(agentSessions.state, "exited")))
    .all()
  const rows: SubagentRecord[] = []
  for (const { agentId, sessionId, conversationId } of sessions) {
    const root = ctx.chat?.currentConversation(sessionId) ?? conversationId
    if (!root || !safeId.test(root)) continue
    let children: Children
    if (agentId === "claude-code")
      children = await claudeChildren(environment.CLAUDE_CONFIG_DIR || join(home, ".claude"), root)
    else if (agentId === "codex")
      children = codexChildren(environment.CODEX_HOME || join(home, ".codex"), root)
    else if (agentId === "gemini")
      children = (parent) => agyChildren(environment.GEMINI_HOME || join(home, ".gemini"), parent)
    else if (agentId === "opencode") {
      const path = await ctx.chat?.locate(sessionId, agentId, root)
      if (!path) continue
      children = opencodeChildren(path, root)
    } else continue
    const pending = ctx.structured?.pendingChildren(sessionId)
    const seen = new Set([root])
    const queue = [{ conversationId: root, id: sessionId, depth: 0 }]
    for (const parent of queue) {
      for (const child of await children(parent.conversationId)) {
        if (seen.has(child.conversationId)) continue
        seen.add(child.conversationId)
        const row = {
          ...child,
          savedHistory:
            child.savedHistory ??
            (child.transcriptPath
              ? ((await stat(child.transcriptPath).catch(unavailable))?.size ?? 0) > 0
              : undefined),
          pendingDecision: pending?.has(child.conversationId),
          root,
          parentConversationId: parent.conversationId,
          agentId,
          sessionId,
          id: `${sessionId}:${child.conversationId}`,
          parentId: parent.id,
          depth: parent.depth + 1,
        }
        rows.push(row)
        queue.push(row)
      }
    }
  }
  return rows
}
