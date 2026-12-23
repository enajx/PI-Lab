import { EventEmitter } from "node:events"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  projects,
  resolveChatMigrationsDir,
  runChatMigrations,
  runMigrations,
  workspaces,
  worktrees,
} from "@pi-lab/local-db"
import { BUILTIN_AGENTS } from "@pi-lab/shared"
import { expect, onTestFinished, test, vi } from "vitest"
import { type ChatImportJob, runChatImport } from "../../chat/chatImport"
import type { AppContext } from "../context"
import { createCallerFactory, router } from "../trpc"
import { chatCleanup } from "./chatCleanup"
import { chatImport } from "./chatImport"

let holdCopy: Promise<void> | undefined
/** Run the worker job in this process. Only the thread boundary is replaced. */
vi.mock("node:worker_threads", async (original) => ({
  ...(await original<typeof import("node:worker_threads")>()),
  Worker: class extends EventEmitter {
    constructor(_file: string, { workerData: job }: { workerData: ChatImportJob }) {
      super()
      void Promise.resolve(job.op === "copy" ? holdCopy : undefined)
        .then(() => runChatImport(job))
        .then(
          (value) => this.emit("message", value),
          (error) => this.emit("error", error),
        )
    }
    unref() {}
  },
}))

/** Only temporary databases and synthetic agent homes are visible to these procedures. */
function fixture() {
  const base = mkdtempSync(join(tmpdir(), "pi-lab-router-import-"))
  const { db, sqlite } = runMigrations(join(base, "local.db"))
  const { sqlite: chats } = runChatMigrations(
    join(base, "chats.db"),
    resolveChatMigrationsDir(),
    null,
  )
  onTestFinished(() => {
    holdCopy = undefined
    chats.close()
    sqlite.close()
    rmSync(base, { recursive: true, force: true })
  })
  const ctx = {
    db,
    chat: { database: chats, historyChanged: () => undefined },
    agentCatalog: BUILTIN_AGENTS,
    getAgentLaunchEnvironment: async () => ({ HOME: base, OPENCODE_DB: join(base, "oc.db") }),
    resolveAgentExecutable: async () => null,
  } as unknown as AppContext
  const api = createCallerFactory(router({ ...chatImport, ...chatCleanup }))(ctx)
  function claude(id: string, cwd: string) {
    const folder = join(base, ".claude", "projects", "sample")
    mkdirSync(folder, { recursive: true })
    writeFileSync(
      join(folder, `${id}.jsonl`),
      JSON.stringify({
        type: "user",
        sessionId: id,
        uuid: "q",
        entrypoint: "cli",
        message: { content: id },
        cwd,
        timestamp: "2026-01-01T00:00:00Z",
      }),
    )
  }
  const copy = (token: string) =>
    api.importChats({ token, apps: ["Claude Code"], includeHeadless: false })
  return { base, db, chats, api, ctx, claude, copy }
}

test("import keeps sibling folders in a monorepo worktree outside a project's chats", async () => {
  const { base, db, chats, api, claude, copy } = fixture()
  const repoPath = join(base, "main", "weather")
  const checkout = join(base, "checkout")
  const own = join(checkout, "weather")
  const other = join(checkout, "sibling")
  for (const path of [repoPath, join(base, "main", ".git"), own, other])
    mkdirSync(path, { recursive: true })
  db.insert(projects).values({ id: "weather", repoPath, name: "Weather" }).run()
  db.insert(worktrees)
    .values({ id: "wt", projectId: "weather", path: checkout, branch: "test" })
    .run()
  db.insert(workspaces)
    .values({
      worktreeId: "wt",
      projectId: "weather",
      kind: "worktree",
      name: "worker",
      branch: "test",
    })
    .run()
  claude("sibling", other)
  claude("own", own)
  await copy((await api.previewImport()).token)
  expect(chats.prepare("SELECT title FROM chats WHERE project_id='weather'").pluck().all()).toEqual(
    ["own"],
  )
})

test("a chat import holds off clean up and the monthly reminder until the last batch", async () => {
  const { base, chats, api, claude, copy } = fixture()
  claude("external", base)
  chats.exec(`INSERT INTO chats(id,agent_id,conversation_id,project_path,source,title,created_at,last_activity,saved_size)
    VALUES('old','codex','old','/demo','pi-lab','Old',1,1,500000000)`)
  const { token } = await api.previewImport()
  const period = (await api.storage()).period
  let release!: () => void
  holdCopy = new Promise((resolve) => {
    release = resolve
  })
  const importing = copy(token)
  try {
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect.soft(await api.cleanupOffer()).toBeNull()
    await expect(api.cleanUp({ period })).rejects.toThrow(/import to finish/)
  } finally {
    release()
    await importing
  }
  expect(await api.cleanupOffer()).not.toBeNull()
})

test("a chat import can use the same preview once a concurrent clean up finishes", async () => {
  const { base, chats, ctx, api, claude, copy } = fixture()
  claude("external", base)
  const { token } = await api.previewImport()
  chats.exec(`INSERT INTO chats(id,agent_id,conversation_id,project_path,source,title,created_at,last_activity)
    VALUES('old','claude-code','old','/demo','pi-lab','Old',1,1)`)
  let release!: () => void
  const active = new Promise<null>((resolve) => {
    release = () => resolve(null)
  })
  ctx.resolveAgentExecutable = () => active
  const cleaning = api.cleanUp({ period: (await api.storage()).period })
  try {
    await new Promise<void>((resolve) => setImmediate(resolve))
    await expect(copy(token)).rejects.toThrow(/clean up to finish/)
  } finally {
    release()
    await cleaning
  }
  expect((await copy(token)).imported).toBe(1)
})
