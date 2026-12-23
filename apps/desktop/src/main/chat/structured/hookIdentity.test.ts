import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { agentSessions, projects, runMigrations } from "@pi-lab/local-db"
import { expect, test } from "vitest"
import { ActivityRegistry, systemActivityClock, systemActivityScheduler } from "../../activity"
import { ChatService } from "../chatService"

test("terminal hooks identify the parent conversation for switching without a subagent replacing it", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "hooks-"))
  const local = runMigrations(join(root, "local.db"))
  const registry = new ActivityRegistry({
    clock: systemActivityClock,
    scheduler: systemActivityScheduler,
  })
  const service = new ChatService({
    db: local.db,
    registry,
    hookRoot: root,
    getDaemonClient: async () => {
      throw Error("no PTY")
    },
    claudeConfigDir: async () => root,
    agyHomeDir: async () => root,
    opencodeDatabase: async () => root,
    logger: console,
  })
  onTestFinished(() => {
    service.dispose()
    registry.dispose()
    local.sqlite.close()
    rmSync(root, { recursive: true, force: true })
  })
  local.db.insert(projects).values({ id: "p", name: "Demo", repoPath: root }).run()
  local.db
    .insert(agentSessions)
    .values({ id: "s", projectId: "p", sessionId: "term", agentId: "codex" })
    .run()
  const hooks = service.prepareLaunch("codex")
  if (!hooks) throw Error("Missing hooks")
  const hook = (name: string, payload: object) =>
    writeFileSync(
      join(root, hooks.key, `${name}.json`),
      JSON.stringify({ hook_event_name: "Stop", ...payload }),
    )
  hook("first", { session_id: "parent" })
  hook("second", { session_id: "child", agent_id: "subagent" })
  service.launched(hooks.key, "term", root)
  expect(service.currentConversation("term")).toBe("parent")
})
