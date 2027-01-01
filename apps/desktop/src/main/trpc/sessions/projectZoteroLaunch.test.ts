import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveChatMigrationsDir, runChatMigrations } from "@pi-lab/local-db"
import { expect, test } from "vitest"
import { hookGroups } from "../../chat/hookLaunch"
import { StructuredChats } from "../../chat/structured/service"
import { createHarness } from "../testHarness"

/** Real PTY, worktree and ACP pipes. Only Zotero HTTP and the agent are stand-ins. */
test("Terminal and Chat in worktrees see the project Zotero index without starting an extra turn", async ({
  onTestFinished,
}) => {
  let paper = ""
  const h = await createHarness(
    ["claude-code", "gemini"].map((id) => ({ id, label: id, command: "agent", detect: "agent" })),
    {
      httpFetch: async (input) => {
        const path = new URL(String(input)).pathname
        if (path.endsWith("/collections/ABC"))
          return Response.json({ key: "ABC", data: { name: "Experiments" } })
        if (path.endsWith("/collections/ABC/items"))
          return Response.json([
            { key: "PDF", data: { itemType: "attachment", linkMode: "linked_file", path: paper } },
          ])
        return Response.json([])
      },
      getAgentLaunchEnvironment: async () => ({
        PATH: process.env.PATH ?? "",
        PI_LAB_ZOTERO_INDEX: "stale",
      }),
    },
  )
  const { sqlite } = runChatMigrations(
    join(h.dataDir, "chats.db"),
    resolveChatMigrationsDir(),
    null,
  )
  const service = new StructuredChats(sqlite, () => {})
  h.context.structured = service
  onTestFinished(async () => {
    await service.shutdown()
    sqlite.close()
    await h.dispose()
  })
  const projectId = (await h.caller.projects.open({ path: h.repoDir })).id
  const index = join(h.repoDir, "zotero", "index.json")
  paper = join(h.dataDir, "example paper.pdf")
  writeFileSync(paper, "sample paper")
  const api = h.caller.science.library
  await api.connect({ kind: "zotero", mode: "local" })
  await api.saveProjectZotero({ projectId, keys: ["ABC"] })
  const command = join(h.dataDir, "agent")
  writeFileSync(
    command,
    `#!/usr/bin/env node
 const fs=require("node:fs")
 const path=process.env.PI_LAB_ZOTERO_INDEX
 const args=process.argv.slice(2)
 const ref=path && fs.existsSync(path) && JSON.parse(fs.readFileSync(path,"utf8"))[0]
 const paper=ref && fs.readFileSync(ref.path,"utf8")
 fs.writeFileSync(__filename+".seen",JSON.stringify({path,args,cwd:process.cwd(),paper}))
 if(args[0]==="acp"){
 require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {method,id,params}=JSON.parse(line)
 const reply=result=>console.log(JSON.stringify({jsonrpc:"2.0",id,result}))
 if(method==="initialize")reply({protocolVersion:1,agentCapabilities:{}})
 else if(method==="session/new")reply({sessionId:"thread"})
 else if(method==="session/prompt"){
 fs.appendFileSync(__filename+".prompts",JSON.stringify(params.prompt)+"\\n")
 reply({stopReason:"end_turn"})
 }
 else throw Error(method)
 })
 }else setInterval(()=>{},1000)
 `,
    { mode: 0o700 },
  )
  await h.caller.settings.updateAgents({
    executableOverrides: { "claude-code": command, gemini: command },
  })
  const start = (sessionMode: "terminal" | "chat") =>
    h.caller.sessions.start({
      projectId,
      agentId: sessionMode === "chat" ? "gemini" : "claude-code",
      sessionMode,
      origin: "project",
      workspaceMode: "worktree",
    })
  const seen = () => JSON.parse(readFileSync(`${command}.seen`, "utf8"))
  await start("terminal")
  await expect.poll(seen).toMatchObject({ path: index, paper: "sample paper" })
  expect(seen().cwd).not.toEqual(h.repoDir)
  expect(seen().args).toContain("--append-system-prompt")
  expect(seen().args.join(" ")).toContain(index)
  const { sessionId } = await start("chat")
  expect(seen()).toMatchObject({ path: index, paper: "sample paper" })
  expect(seen().cwd).not.toEqual(h.repoDir)
  expect(service.read(sessionId, null).page.items).toHaveLength(0)
  for (const text of ["first", "second"]) {
    await service.command(sessionId, {
      type: "send",
      delivery: "queue",
      message: { id: text, text },
    })
    await expect.poll(() => service.read(sessionId, null).working).toBe(false)
  }
  const prompts = readFileSync(`${command}.prompts`, "utf8").trim().split("\n")
  expect(prompts).toHaveLength(2)
  expect(prompts[0]).toContain(index)
  expect(prompts[1]).not.toContain(index)
  expect(service.read(sessionId, null).page.items.flatMap((i) => i.events)).toMatchObject([
    { text: "first" },
    { text: "second" },
  ])
  await api.saveProjectZotero({ projectId, keys: [] })
  await start("terminal")
  await expect.poll(seen).not.toHaveProperty("path")
  expect(seen().args).not.toContain("--append-system-prompt")
})

test("Codex SessionStart adds Zotero context only for linked launches", ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), "pl-zotero-"))
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }))
  const command = hookGroups("codex").SessionStart?.[0]?.hooks[0]?.command
  if (!command) throw Error("Missing SessionStart hook")
  const run = (env: NodeJS.ProcessEnv) =>
    execFileSync("/bin/sh", ["-c", command], {
      input: "{}",
      env,
      encoding: "utf8",
    })
  expect(run({ PI_LAB_ZOTERO_INDEX: "/work/zotero/index.json" })).toBe("")
  expect(run({ PI_LAB_HOOK_DIR: dir })).toBe("")
  const output = JSON.parse(
    run({ PI_LAB_HOOK_DIR: dir, PI_LAB_ZOTERO_INDEX: "/work/zotero/index.json" }),
  )
  expect(output.hookSpecificOutput).toMatchObject({
    hookEventName: "SessionStart",
    additionalContext: expect.stringContaining("PI_LAB_ZOTERO_INDEX"),
  })
})
