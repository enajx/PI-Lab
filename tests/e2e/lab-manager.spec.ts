import { execFile } from "node:child_process"
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { _electron as electron, expect, test } from "./fixtures/playwright"
import { connectServer, installChatHooks } from "./fixtures/serverClient"

const here = dirname(fileURLToPath(import.meta.url))
const desktop = join(here, "../../apps/desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string

/** Real desktop app, daemon and chat with an isolated Claude Code stand-in. */
test("Lab manager opts in, briefs one orchestrator and reopens its project chat", async () => {
  test.skip(process.platform === "win32", "POSIX fixture")
  test.setTimeout(90000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pl-lab-")))
  const project = join(dataDir, "sample")
  await promisify(execFile)("git", ["init", "-b", "main", project])
  const other = join(dataDir, "other")
  await mkdir(other)
  const skill = join(project, ".agents/skills/inspect-fixture")
  await mkdir(skill, { recursive: true })
  await writeFile(
    join(skill, "SKILL.md"),
    "---\nname: inspect-fixture\ndescription: Inspect fixture data\n---\nRead fixture data.",
  )
  const fixture = join(dataDir, "stand-in")
  const log = join(dataDir, "args")
  await writeFile(log, "")
  await writeFile(
    fixture,
    `#!/bin/sh
printf '%s\\n' "$@" >> '${log}'
exec '${process.execPath}' '${join(here, "fixtures/chatStandIn.cjs")}' claude "$@"
`,
  )
  await chmod(fixture, 0o755)
  const app = await electron.launch({
    executablePath: electronPath,
    args: [join(desktop, "out/main/index.js")],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: project,
      CLAUDE_CONFIG_DIR: join(dataDir, "claude"),
    },
  })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30000 })
    const server = connectServer(dataDir)
    await installChatHooks(server.client, dataDir, "claude-code")
    await server.client.settings.updateAgents.mutate({
      executableOverrides: { "claude-code": fixture },
    })
    await expect(page.getByTestId("project-item")).toHaveCount(1)
    await server.client.projects.open.mutate({ path: other })
    server.close()
    await page.reload()
    await expect(page.getByTestId("project-item")).toHaveCount(2)
    const lab = page.locator('[data-science-tab="lab"]:visible')
    await expect(lab).toHaveCount(0)
    await page.getByTestId("nav-settings").click()
    await page.getByTestId("settings-nav-sections").click()
    await page.getByTestId("settings-show-lab-section").click({ timeout: 5000 })
    // This flow covers switching views on a running terminal, an opt-in experiment.
    await page.getByTestId("settings-nav-experimental").click()
    await expect(page.getByTestId("settings-terminal-chat")).toHaveAttribute(
      "aria-checked",
      "false",
    )
    await page.getByTestId("settings-terminal-chat").click()
    await page.getByTestId("settings-back").click()
    await lab.click()
    const panel = page.getByTestId("science-lab").locator("aside")
    await panel.getByRole("button", { name: /sample/ }).click()
    await page.getByLabel("Orchestrator agent").selectOption("claude-code")
    await page.getByLabel("Orchestrator prompt").fill("Check assumptions")
    await page.getByRole("button", { name: "Next", exact: true }).click()
    await page.getByLabel("Project memory").fill("Use synthetic fixtures")
    await page.getByRole("checkbox", { name: /inspect-fixture/ }).check({ timeout: 5000 })
    await page.getByRole("button", { name: "Save setup" }).click()
    expect(await readFile(log, "utf8")).toBe("")
    await page.getByRole("button", { name: "Start orchestrator" }).click()
    const input = page.getByTestId("chat-input")
    await expect(input).toBeVisible({ timeout: 15000 })
    await page.getByTestId("session-view-terminal").click()
    await expect(page.getByTestId("terminal")).toContainText("Claude Code stand-in", {
      timeout: 15000,
    })
    await page.getByTestId("session-view-chat").click()
    expect(await readFile(log, "utf8")).toContain("inspect-fixture/SKILL.md")
    await expect.poll(() => readFile(log, "utf8")).toContain("Use synthetic fixtures")
    expect(await readFile(log, "utf8")).toContain("Check assumptions")
    await input.fill("check this project")
    await input.press("Enter")
    const chat = page.getByTestId("chat-view")
    await expect(chat).toContainText("Echo: check this project", { timeout: 15000 })
    const args = (await readFile(log, "utf8")).split("\n")
    const conversationId = args[args.lastIndexOf("--session-id") + 1]
    expect(conversationId).toMatch(/^[a-f0-9-]{36}$/)
    const workers = join(
      dataDir,
      "claude",
      "projects",
      project.replace(/[^a-zA-Z0-9]/g, "-"),
      conversationId,
      "subagents",
    )
    await mkdir(workers, { recursive: true })
    await writeFile(
      join(workers, "agent-blue.meta.json"),
      JSON.stringify({
        description: "Blue",
        spawnDepth: 1,
      }),
    )
    await writeFile(
      join(workers, "agent-green.meta.json"),
      JSON.stringify({
        parentAgentId: "blue",
        description: "Green",
        spawnDepth: 2,
      }),
    )
    // The small preview opens the full graph, and the footer count goes back.
    const openGraph = panel.getByRole("button", { name: "Open agent graph" })
    await openGraph.click()
    const agents = page.getByRole("list", { name: "Agents" })
    const orchestrator = agents.getByRole("button", { name: /^Orchestrator, Idle/ })
    await expect(orchestrator).toBeAttached()
    await expect(agents.getByRole("button", { name: /^Blue, .*Subagent/ })).toBeAttached({
      timeout: 15000,
    })
    await expect(agents.getByRole("button", { name: /^Green, .*Subagent/ })).toBeAttached()
    await page.getByRole("button", { name: "Subagents", exact: true }).click()
    await expect(agents.getByRole("button", { name: /Subagent/ })).toHaveCount(0)
    await page.getByRole("button", { name: "Subagents", exact: true }).click()
    await orchestrator.press("Enter")
    await expect(page.getByTestId("agent-graph-card")).toContainText("Orchestrator")
    // The tree shows the same sessions, and the choice of view lasts.
    await page.getByRole("radio", { name: "Tree" }).check({ force: true })
    const tree = page.getByTestId("agent-tree")
    await expect(tree.getByText("Blue", { exact: true })).toBeVisible()
    await tree.getByText("Blue", { exact: true }).click()
    const treeCard = page.getByTestId("agent-graph-card")
    await expect(treeCard).toContainText("Blue")
    // A dimmed node beside the lit way still takes the click.
    await page.getByRole("button", { name: "Tasks and branches", exact: true }).click()
    await tree.getByText("main", { exact: true }).first().click({ timeout: 15000 })
    await expect(treeCard).toContainText("Git branch")
    await page.getByRole("button", { name: "Tasks and branches", exact: true }).click()
    await expect(treeCard).toHaveCount(0)
    await tree.getByText("Blue", { exact: true }).click()
    await treeCard.getByRole("button", { name: "Orchestrator" }).click()
    await expect(page.getByRole("dialog", { name: "Orchestrator" })).toBeVisible()
    await page.getByTestId("status-bar-agents").click()
    await page.getByTestId("status-bar-agents").click()
    await expect(tree).toBeVisible()
    await page.getByRole("radio", { name: "Graph" }).check({ force: true })
    await expect(tree).toHaveCount(0)
    await page.getByTestId("status-bar-agents").click()
    await expect(chat).toContainText("Echo: check this project")
    await panel.getByRole("button", { name: /other/ }).click()
    await expect(page.getByLabel("Orchestrator prompt")).not.toHaveValue("Check assumptions")
    await page.getByRole("button", { name: "Next", exact: true }).click()
    await expect(page.getByLabel("Project memory")).toHaveValue("")
    await expect(chat).toHaveCount(0)
    await panel.getByRole("button", { name: /sample/ }).click()
    await expect(chat).toContainText("Echo: check this project")
    await page.getByTestId("nav-settings").click()
    await page.getByTestId("settings-back").click()
    await expect(chat).toContainText("Echo: check this project")
    await page.getByRole("button", { name: "Stop orchestrator" }).click()
    await page.getByRole("button", { name: "Confirm stop" }).click()
    await expect(page.getByRole("button", { name: "Start orchestrator" })).toBeVisible()
    // The ended session is now history, which stays off until it is asked for.
    await openGraph.click()
    await expect(page.getByText("No sessions to show.")).toBeVisible()
    await page.getByRole("button", { name: "Past sessions", exact: true }).click()
    await page.getByRole("menuitemradio", { name: "Today" }).click()
    await expect(agents.getByRole("button", { name: /^sample, .*1 past session/ })).toBeAttached({
      timeout: 15000,
    })
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
