import { existsSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { type Profile, previousInstall, test } from "./fixtures/chatProfile"
import { expect, type Page } from "./fixtures/playwright"
import { connectServer } from "./fixtures/serverClient"

test.skip(process.platform === "win32", "POSIX stand-in")
test.beforeEach(() => test.setTimeout(120_000))

/** The stand-in reports only the MCP settings from its own command and environment. */
interface Probe {
  token: string | null
  url: string | null
  inArgs: boolean
  privateConfig: boolean
}

/** Launch an agent with the real project, settings, server and PTY. */
async function launchProbe(profile: Profile, agentId: string, projectId: string) {
  const executable = join(profile.dir, "observe")
  const result = join(profile.dir, crypto.randomUUID())
  const probe = resolve("tests/e2e/fixtures/agentChatSearch.cjs")
  await writeFile(
    executable,
    `#!/bin/sh\nexec '${process.execPath}' '${probe}' '${result}' '${agentId}' "$@"\n`,
    { mode: 0o700 },
  )
  const { client, close } = connectServer(profile.dir)
  try {
    await client.settings.updateAgents.mutate({ executableOverrides: { [agentId]: executable } })
    const { sessionId } = await client.sessions.start.mutate({
      agentId,
      projectId,
      origin: "project",
      workspaceMode: "main",
    })
    await expect.poll(() => existsSync(result), { timeout: 10000 }).toBe(true)
    const report: Probe = JSON.parse(await readFile(result, "utf8"))
    expect(report.inArgs).toBe(false)
    if (agentId === "gemini" || (agentId === "claude-code" && report.url))
      expect(report.privateConfig).toBe(true)
    return { ...report, sessionId }
  } finally {
    close()
  }
}

/** Settings stays open while the test launches new agents from the server API. */
async function settings(page: Page) {
  await page.getByTestId("nav-settings").click()
  await page.getByTestId("settings-nav-agents").click()
  const toggle = page.getByTestId("settings-agent-chat-search")
  const scope = page.getByTestId("settings-agent-chat-search-scope")
  await expect(toggle).toBeEnabled()
  return { toggle, scope }
}

test("Agents have no chat search tool until the user enables it in Settings", async ({
  profile,
}, info) => {
  const page = await profile.launch()
  const { client, close } = connectServer(profile.dir)
  try {
    const [project] = await client.projects.list.query()
    if (!project) throw Error("Missing project")
    const off = await launchProbe(profile, "claude-code", project.id)
    expect(off.url).toBeNull()
    expect(off.token).toBeNull()
    const { toggle, scope } = await settings(page)
    await expect(toggle).toHaveAttribute("aria-checked", "false")
    await expect(scope).toHaveValue("project")
    await expect(scope).toBeDisabled()
    const section = page.getByTestId("settings-section-agents")
    await expect(section).toContainText(/provider/i)
    await expect(section).toContainText(/secrets/i)
    await toggle.click()
    await expect(scope).toBeEnabled()
    await page
      .getByTestId("settings-chat-access")
      .screenshot({ path: info.outputPath("agent-chat-search.png") })
    const own = await launchProbe(profile, "claude-code", project.id)
    expect(Boolean(own.url && own.token)).toBe(true)
    await scope.selectOption("all")
    await expect
      .poll(async () => (await client.settings.get.query()).editor.agentChatSearchScope)
      .toBe("all")
    await profile.stop()
    const next = await settings(await profile.launch())
    await expect(next.toggle).toHaveAttribute("aria-checked", "true")
    await expect(next.scope).toHaveValue("all")
  } finally {
    close()
  }
})

/** A real HTTP request with the credentials that only this launch received. */
async function request(agent: Probe, method: string, params: Record<string, unknown>) {
  if (!agent.url || !agent.token) throw Error("The stand-in did not receive the chat MCP server")
  return fetch(agent.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${agent.token}`,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })
}

async function call(agent: Probe, name: string, args: Record<string, unknown>) {
  const response = await request(agent, "tools/call", { name, arguments: args })
  expect(response.status).toBe(200)
  return await response.json()
}

test("Chat tools enforce launch scope, full reads and immediate revocation across running agents", async ({
  profile,
}) => {
  await previousInstall(profile, true)
  await profile.launch()
  const { client, close } = connectServer(profile.dir)
  try {
    const [project] = await client.projects.list.query()
    if (!project) throw Error("No synthetic project")
    const [past] = await client.chat.pastSessions.query({ projectId: project.id })
    if (!past) throw Error("No past session")
    const path = join(profile.dir, "Ridge")
    await mkdir(path)
    const other = await client.projects.open.mutate({ path })
    const { sessionId } = await client.sessions.start.mutate({
      agentId: "claude-code",
      projectId: other.id,
      origin: "project",
    })
    const screen = async () => (await client.terminal.screenText.query({ sessionId })).text
    await expect.poll(screen, { timeout: 15000 }).toContain("Claude Code stand-in")
    for (const data of ["Ridge chose redwood", "quit"]) {
      await client.terminal.write.mutate({ sessionId, data })
      await new Promise((resolve) => setTimeout(resolve, 600))
      await client.terminal.write.mutate({ sessionId, data: "\r" })
      if (data !== "quit") await expect.poll(screen).toContain("Echo: Ridge chose redwood")
    }
    const prior = () => client.chat.pastSessions.query({ projectId: other.id })
    await expect.poll(prior).toHaveLength(1)
    const [ridge] = await prior()
    if (!ridge) throw Error("Missing other chat")
    await client.settings.updateEditor.mutate({ agentChatSearchEnabled: true })
    const own = await launchProbe(profile, "codex", project.id)
    expect(Boolean(own.url && own.token)).toBe(true)
    const init = await request(own, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    })
    expect((await init.json()).result.capabilities.tools).toBeDefined()
    const list = await request(own, "tools/list", {})
    expect((await list.json()).result.tools.map((x: { name: string }) => x.name).sort()).toEqual([
      "read_chat",
      "search_chats",
    ])
    const query = (agent: Probe, query: string) => call(agent, "search_chats", { query })
    const read = (agent: Probe, chatId: string) => call(agent, "read_chat", { chatId })
    expect((await read(own, past.chatId)).result.isError).toBe(true)
    const found = await query(own, "past")
    expect(found.result.structuredContent.hits).toEqual([
      expect.objectContaining({
        chatId: past.chatId,
        agent: "Claude Code",
        date: expect.stringMatching(/^\d{4}-/),
        snippet: "past turn",
      }),
    ])
    expect(JSON.stringify(found.result.content)).toMatch(/history|historical/i)
    const full = await read(own, past.chatId)
    expect(JSON.stringify(full.result.content)).toContain("past turn")
    expect((await query(own, "Ridge")).result.structuredContent.hits).toEqual([])
    expect((await read(own, ridge.chatId)).result.isError).toBe(true)
    const attempted = await call(own, "search_chats", {
      query: "Ridge",
      projectId: other.id,
      scope: "all",
    })
    expect(JSON.stringify(attempted)).not.toContain("redwood")
    await client.settings.updateEditor.mutate({ agentChatSearchScope: "all" })
    expect((await query(own, "Ridge")).result.structuredContent.hits).toEqual([])
    const all = await launchProbe(profile, "claude-code", project.id)
    expect(all.token === own.token).toBe(false)
    const across = await query(all, "Ridge")
    expect(across.result.structuredContent.hits[0]).toMatchObject({
      projectName: "Ridge",
      chatId: ridge.chatId,
    })
    expect(JSON.stringify((await read(all, ridge.chatId)).result.content)).toContain("redwood")
    expect((await read(own, ridge.chatId)).result.isError).toBe(true)
    await client.settings.updateEditor.mutate({ agentChatSearchEnabled: false })
    for (const agent of [all, own])
      expect((await request(agent, "tools/list", {})).status).toBe(403)
    const off = await launchProbe(profile, "opencode", project.id)
    expect(off.token).toBeNull()
    expect(off.url).toBeNull()
    await client.settings.updateEditor.mutate({
      agentChatSearchEnabled: true,
      agentChatSearchScope: "project",
    })
    expect((await request(all, "tools/list", {})).status).toBe(403)
    const latest = await launchProbe(profile, "opencode", project.id)
    expect((await query(latest, "past")).result.structuredContent.hits).toHaveLength(1)
    await client.terminal.kill.mutate({ sessionId: latest.sessionId })
    await expect.poll(async () => (await request(latest, "tools/list", {})).status).toBe(403)
    await client.settings.updateEditor.mutate({ agentChatSearchScope: "all" })
    const beforeReset = await launchProbe(profile, "claude-code", project.id)
    expect(
      (await query(beforeReset, "Ridge")).result.structuredContent.hits.length,
    ).toBeGreaterThan(0)
    await client.alphaTesting.resetPreferences.mutate()
    await client.settings.updateEditor.mutate({ agentChatSearchEnabled: true })
    expect((await request(beforeReset, "tools/list", {})).status).toBe(403)
  } finally {
    close()
  }
})

test("agy gets a private launch configuration without writing to the user's MCP settings", async ({
  profile,
}) => {
  await previousInstall(profile, true)
  const orphan = join(profile.dir, "agent-hooks", "interrupted", "agy", "config")
  await mkdir(orphan, { recursive: true })
  await writeFile(join(orphan, "mcp_config.json"), "{}")
  await profile.launch()
  expect(existsSync(orphan)).toBe(false)
  const { client, close } = connectServer(profile.dir)
  try {
    const [project] = await client.projects.list.query()
    if (!project) throw Error("No synthetic project")
    const config = join(profile.dir, "gemini-home", "config")
    await mkdir(config, { recursive: true })
    const settingsFile = join(config, "mcp_config.json")
    const settingsText = JSON.stringify({ mcpServers: { local: { command: "sample-tool" } } })
    await writeFile(settingsFile, settingsText)
    const plain = await launchProbe(profile, "gemini", project.id)
    expect(plain.url).toBeNull()
    await client.settings.updateEditor.mutate({ agentChatSearchEnabled: true })
    const agy = await launchProbe(profile, "gemini", project.id)
    expect(Boolean(agy.url && agy.token)).toBe(true)
    const result = await call(agy, "search_chats", { query: "past" })
    expect(result.result.structuredContent.hits[0].snippet).toBe("past turn")
    await client.terminal.kill.mutate({ sessionId: agy.sessionId })
    await expect.poll(async () => (await request(agy, "tools/list", {})).status).toBe(403)
    expect(await readFile(settingsFile, "utf8")).toBe(settingsText)
  } finally {
    close()
  }
})
