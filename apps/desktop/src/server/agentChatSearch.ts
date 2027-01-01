import { randomBytes } from "node:crypto"
import { rmSync, writeFileSync } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { join } from "node:path"
import { getSettingsOrDefaults, projects } from "@pi-lab/local-db"
import type { DaemonApi, SessionInfo, SpawnParams } from "@pi-lab/pty-daemon"
import { eq } from "drizzle-orm"
import type { ActivityRegistry } from "../main/activity"
import { experimentContext } from "../main/agents/experimentContext"
import { zoteroContext, zoteroTerminalArgs } from "../main/agents/zoteroContext"
import { agyChatSearchArgs } from "../main/chat/agyChatSearch"
import { agyHomeDir } from "../main/chat/agyHooks"
import { HOOK_DIR_VARIABLE } from "../main/chat/hookLaunch"
import { repairMovedApprovals } from "../main/chat/managedHooks"
import type { AppContext } from "../main/trpc/context"
import { projectZoteroIndex } from "../main/trpc/science/library/projectZoteroLinks"

export interface ChatGrant {
  projectId: string
  all: boolean
  sessionId: string | null
  hits: Set<string>
}

const TOKEN = "PI_LAB_CHAT_TOKEN"

/** Give only interactive launches an MCP client. Settings never modify a user's CLI configuration. */
export async function spawnWithChatSearch(
  ctx: AppContext,
  client: DaemonApi,
  agentId: string,
  projectId: string,
  launch: SpawnParams,
): Promise<SessionInfo> {
  const service = ctx.agentChatSearch
  // Also strip the daemon's copy when it outlives a server nested in another agent.
  const env = { ...launch.env }
  if (agentId === "codex") {
    await repairMovedApprovals(env).catch((error: unknown) =>
      console.warn("Could not check PI Lab hook approvals before starting Codex.", error),
    )
  }
  delete env[TOKEN]
  const unsetEnv = [...(launch.unsetEnv ?? [])]
  // The project checkout owns the index, even if this launch runs in a worktree.
  const index = await projectZoteroIndex(ctx, projectId)
  let args = [...(launch.args ?? [])]
  // buildLaunchArgv puts agy's session settings before any user-supplied options.
  // Use a non-JSON suffix so the hook reader leaves this file alone.
  const launchDir = env[HOOK_DIR_VARIABLE]
  if (agentId === "gemini" && launchDir) {
    const flag = args.indexOf("--settings")
    const settings = args[flag + 1]
    if (flag >= 0 && settings?.startsWith('{"trustedWorkspaces":')) {
      const file = join(launchDir, "agy.settings")
      writeFileSync(file, settings, { mode: 0o600, flag: "wx" })
      args[flag + 1] = file
    }
  }
  if (index) {
    env.PI_LAB_ZOTERO_INDEX = index
    args = zoteroTerminalArgs(agentId, args, index)
  } else {
    delete env.PI_LAB_ZOTERO_INDEX
    unsetEnv.push("PI_LAB_ZOTERO_INDEX")
  }
  const tracking = experimentContext(ctx, projectId)
  if (tracking && (agentId === "codex" || agentId === "claude-code")) {
    const additionalContext =
      agentId === "codex" && index ? [zoteroContext(index), tracking].join("\n") : tracking
    env.PI_LAB_SESSION_START = JSON.stringify({
      hookSpecificOutput: { hookEventName: "SessionStart", additionalContext },
    })
  } else {
    delete env.PI_LAB_SESSION_START
    unsetEnv.push("PI_LAB_SESSION_START")
  }
  const plain = { ...launch, args, env, unsetEnv: [...unsetEnv, TOKEN] }
  if (
    !service ||
    !getSettingsOrDefaults(ctx.db).editor.agentChatSearchEnabled ||
    !["claude-code", "codex", "opencode", "gemini"].includes(agentId)
  )
    return client.spawn(plain)
  const url = await service.endpoint()
  const settings = getSettingsOrDefaults(ctx.db).editor
  if (!settings.agentChatSearchEnabled) return client.spawn(plain)
  const token = randomBytes(32).toString("hex")
  const hooks =
    (agentId === "gemini" || agentId === "claude-code") && !env[HOOK_DIR_VARIABLE]
      ? ctx.chat?.prepareLaunch(agentId)
      : null
  if (hooks) Object.assign(env, hooks.env)
  const dir = env[HOOK_DIR_VARIABLE]
  if (agentId === "gemini") {
    if (!dir) throw new Error("Chat search needs a private folder for the agy launch.")
    args.unshift(...agyChatSearchArgs(dir, agyHomeDir(env), url, token))
  } else {
    env[TOKEN] = token
    if (agentId === "claude-code") {
      const pi_lab = { type: "http", url, headers: { Authorization: `Bearer \${${TOKEN}}` } }
      if (!dir) throw new Error("Chat search needs a private folder for the Claude Code launch.")
      // The hook reader consumes every *.json file at the top of this folder.
      const file = join(dir, "mcp.config")
      writeFileSync(file, JSON.stringify({ mcpServers: { pi_lab } }), { mode: 0o600, flag: "wx" })
      args.unshift("--mcp-config", file)
    } else if (agentId === "codex") {
      args.unshift("-c", `mcp_servers.pi_lab={url="${url}",bearer_token_env_var="${TOKEN}"}`)
    } else {
      const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || "{}")
      const pi_lab = {
        type: "remote",
        url,
        oauth: false,
        headers: { Authorization: `Bearer {env:${TOKEN}}` },
      }
      env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
        ...config,
        mcp: { ...config.mcp, servers: { ...config.mcp?.servers, pi_lab } },
      })
    }
  }
  const session = await service.launch(
    token,
    projectId,
    settings.agentChatSearchScope === "all",
    () =>
      client
        .spawn(agentId === "gemini" ? plain : { ...plain, unsetEnv })
        .catch((error: unknown) => {
          if (agentId === "claude-code" && dir) rmSync(join(dir, "mcp.config"), { force: true })
          if (agentId === "gemini" && dir)
            rmSync(join(dir, "agy"), { recursive: true, force: true })
          throw error
        }),
  )
  if (hooks) ctx.chat?.launched(hooks.key, session.id, launch.cwd ?? "")
  return session
}

/** One loopback listener per PI Lab server. A launch token never authorizes the app's own API. */
export class AgentChatSearch {
  readonly #grants = new Map<string, ChatGrant>()
  readonly #context: () => AppContext
  readonly #unsubscribe: () => void
  readonly #server = createServer((request, response) => {
    void this.#handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500)
      response.end("PI Lab could not answer the chat request.")
    })
  })
  #ready: Promise<string> | undefined

  constructor(registry: ActivityRegistry, context: () => AppContext) {
    this.#context = context
    this.#unsubscribe = registry.subscribe(({ snapshot }) => {
      if (!this.#grants.size) return
      const exited = new Set(
        snapshot.sessions.filter((row) => row.state === "exited").map((row) => row.sessionId),
      )
      for (const [token, grant] of this.#grants)
        if (grant.sessionId && exited.has(grant.sessionId)) this.#grants.delete(token)
    })
  }

  /** No listening socket or CLI instructions until the first enabled launch. */
  endpoint(): Promise<string> {
    this.#ready ??= new Promise<string>((resolve, reject) => {
      this.#server.once("error", reject)
      this.#server.listen(0, "127.0.0.1", () => {
        this.#server.off("error", reject)
        const addr = this.#server.address()
        if (!addr || typeof addr === "string")
          return reject(new Error("No local chat server port."))
        resolve(`http://127.0.0.1:${addr.port}/mcp`)
      })
    })
    return this.#ready
  }

  /** Register before spawning. A simultaneous disable must not be undone when spawn resolves. */
  async launch(
    token: string,
    projectId: string,
    all: boolean,
    spawn: () => Promise<SessionInfo>,
  ): Promise<SessionInfo> {
    const grant: ChatGrant = { projectId, all, hits: new Set(), sessionId: null }
    this.#grants.set(token, grant)
    const session = await spawn().catch((error: unknown) => {
      this.#grants.delete(token)
      throw error
    })
    grant.sessionId = session.id
    return session
  }

  /** Disable permanently for all existing launches, even on a later re-enable. */
  revokeAll(): void {
    this.#grants.clear()
  }

  /** Invalidate all credentials and stop accepting connections on shutdown. */
  dispose(): void {
    this.revokeAll()
    this.#unsubscribe()
    this.#server.close()
    this.#server.closeAllConnections()
  }

  /** Only CLI clients on this loopback port can use a live grant. Recheck after reading the body. */
  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const host = `127.0.0.1:${req.socket.localPort}`
    const authorization = req.headers.authorization
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : ""
    const grant = this.#grants.get(token)
    if (
      !grant ||
      req.headers.host !== host ||
      req.headers.origin !== undefined ||
      req.url !== "/mcp"
    ) {
      res.writeHead(403).end()
      return
    }
    if (req.method !== "POST") {
      res.writeHead(405, { Allow: "POST" }).end()
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 64 * 1024) {
        res.writeHead(413).end()
        return
      }
      chunks.push(chunk)
    }
    const ctx = this.#context()
    const allowed = () =>
      this.#grants.get(token) === grant &&
      getSettingsOrDefaults(ctx.db).editor.agentChatSearchEnabled &&
      Boolean(
        ctx.db
          .select({ id: projects.id })
          .from(projects)
          .where(eq(projects.id, grant.projectId))
          .get(),
      )
    if (!allowed()) {
      res.writeHead(403).end()
      return
    }
    const headers = new Headers()
    for (const key of ["content-type", "accept", "mcp-protocol-version"]) {
      const value = req.headers[key]
      if (typeof value === "string") headers.set(key, value)
    }
    const request = new Request(`http://${host}/mcp`, {
      method: "POST",
      headers,
      body: Buffer.concat(chunks).toString("utf8"),
    })
    const { chatToolRequest } = await import("./chatTools")
    const response = await chatToolRequest(request, ctx, grant, allowed)
    const body = await response.text()
    if (!allowed()) {
      res.writeHead(403).end()
      return
    }
    res.writeHead(response.status, {
      "content-type": response.headers.get("content-type") ?? "application/json",
      "cache-control": "no-store",
    })
    res.end(body)
  }
}
