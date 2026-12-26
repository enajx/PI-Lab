import { execFile } from "node:child_process"
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "./fixtures/playwright"
import { connectServer } from "./fixtures/serverClient"

const desktop = createRequire(resolve("apps/desktop/package.json"))
const script = resolve("tests/e2e/fixtures/piStandIn.cjs")

/** Switch from CLI login to a Custom provider and pick a model from its list. */
async function configure(page: Page, id: string, label: string, url: string): Promise<void> {
  await page.reload()
  await page.getByTestId("agent-status-control").click()
  const panel = page.getByTestId("agent-status-panel")
  await expect(panel.getByText(label, { exact: true }).locator("..")).toContainText("Signed in")
  await panel.getByRole("button", { name: "Agents & worktrees" }).click()
  const auth = page.getByTestId(`settings-agent-auth-${id}`)
  await expect(auth).toHaveValue("subscription")
  await auth.selectOption("other-provider")
  const fields = page.getByTestId(`provider-fields-${id}`)
  await fields.getByLabel(`${label} provider`).selectOption("custom")
  const address = fields.getByLabel(`${label} provider address`)
  await address.fill(url)
  await address.blur()
  await fields.getByLabel("Custom API key").fill("synthetic-key")
  await fields.getByTestId(`provider-key-save-${id}`).click()
  await expect(fields.locator("datalist option")).toHaveAttribute("value", "fixture")
  const model = fields.getByLabel(`${label} model`)
  await model.fill("fixture")
  await model.blur()
  await page.getByTestId("settings-back").click()
}

/** Start through the project picker, using the same checkout for each session. */
async function start(page: Page, label: string, mode: "terminal" | "chat"): Promise<void> {
  await page.getByTestId("central-add-menu").click()
  await page.getByTestId("central-add-agent").click()
  const picker = page.getByTestId("new-agent-dialog")
  const choice = picker.getByLabel(label, { exact: true }).locator("..")
  await expect(choice).toHaveAttribute("data-available", "true")
  await choice.click()
  await picker.getByTestId("start-main").check()
  await picker.getByTestId(`start-${mode}`).check()
  await expect(picker.getByTestId("start-model")).toHaveValue("fixture")
  await picker.getByRole("button", { name: "Start agent" }).click()
  await expect(picker).toBeHidden()
}

/** Both the terminal's chat view and direct RPC chat must complete a turn. */
async function send(page: Page, text: string, state: "Done" | "Ready"): Promise<void> {
  const chat = page.locator('[data-testid="chat-view"]:visible')
  await chat.getByTestId("chat-input").fill(text)
  await chat.getByTestId("chat-input").press("Enter")
  await expect(chat.getByTestId("chat-assistant").last()).toHaveText(`Echo: ${text}`, {
    timeout: 20_000,
  })
  await expect(chat.getByTestId("chat-state")).toHaveText(state)
}

// Real hidden Electron, server, terminal and history database. Both CLIs are
// stand-ins. They run PI Lab's terminal extension and answer RPC over pipes.
for (const [id, label] of [
  ["pi", "Pi"],
  ["omp", "Oh My Pi"],
] as const) {
  test(`${label} starts from the picker, resumes a terminal chat, replies in RPC chat and starts from Tasks`, async () => {
    test.skip(process.platform === "win32", "POSIX stand-in")
    test.setTimeout(120_000)
    const dir = await realpath(await mkdtemp(join(tmpdir(), "pl-pi-")))
    const repo = join(dir, "repo")
    const executable = join(dir, id)
    const models = createServer((request, response) => {
      const authorized = request.headers.authorization === "Bearer synthetic-key"
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ data: authorized ? [{ id: "fixture" }] : [] }))
    })
    await new Promise<void>((ready) => models.listen(0, "127.0.0.1", ready))
    const url = `http://127.0.0.1:${(models.address() as AddressInfo).port}/v1`
    let app: ElectronApplication | undefined
    let server: ReturnType<typeof connectServer> | undefined
    try {
      const git = promisify(execFile)
      await git("git", ["init", "-b", "main", repo])
      await writeFile(
        join(repo, "TODO.md"),
        "# TODO\n\n## Implementation\n\n- [ ] Compare samples\n",
      )
      await git("git", ["-C", repo, "add", "TODO.md"])
      await git("git", [
        "-C",
        repo,
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.org",
        "commit",
        "-m",
        "fixture",
      ])
      await writeFile(
        executable,
        `#!/bin/sh\nexec '${process.execPath}' '${script}' ${id} "$@"\n`,
        { mode: 0o755 },
      )
      app = await electron.launch({
        executablePath: desktop("electron"),
        args: [resolve("apps/desktop/out/main/index.js")],
        env: {
          ...process.env,
          HOME: dir,
          PI_CODING_AGENT_DIR: join(dir, "agent"),
          PI_LAB_TEST_STAND_IN_DIR: dir,
          PI_LAB_TEST_MODE: "1",
          PI_LAB_TEST_HIDE_WINDOWS: "1",
          PI_LAB_DATA_DIR: dir,
          PI_LAB_SOCKET_PATH: join(dir, "daemon.sock"),
          PI_LAB_TEST_OPEN_PROJECT: repo,
        },
      })
      const page = await app.firstWindow()
      await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
      page.setDefaultTimeout(15_000)
      server = connectServer(dir)
      const { client } = server
      await client.settings.updateAgents.mutate({ executableOverrides: { [id]: executable } })
      await configure(page, id, label, url)
      await page.evaluate(() => localStorage.setItem("pi-lab.terminalChat", "true"))
      await page.getByTestId("project-item").click()

      await start(page, label, "terminal")
      const terminal = page.locator('[data-testid="terminal"]:visible')
      await expect(terminal).toContainText(`${id} ready`, { timeout: 20_000 })
      const sessionId = await terminal.getAttribute("data-session-id")
      if (!sessionId) throw Error("Missing session id")
      await page.getByTestId("session-view-chat").click()
      await send(page, "First turn", "Done")
      await client.terminal.write.mutate({ sessionId, data: "quit\r" })
      await page.getByTestId("central-add-past-sessions").click()
      const row = page.getByTestId("past-chat-row")
      await expect(row).toContainText("First turn")
      await row.click()
      await page.getByTestId("past-chat-continue").click()
      await expect(page.getByTestId("past-chat-dialog")).toContainText(/resume/i)
      await page.getByTestId("past-chat-confirm").click()
      await expect(terminal).toContainText(`${id} resumed`, { timeout: 20_000 })

      await start(page, label, "chat")
      await send(page, "Direct chat", "Ready")

      await page.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
      await page.getByRole("button", { name: "List view" }).click()
      await page.getByRole("button", { name: "Run agent for Compare samples" }).click()
      await page.getByLabel("Agent", { exact: true }).selectOption({ label })
      await page.getByRole("button", { name: "Run agent", exact: true }).click()
      await page
        .getByRole("tab")
        .getByRole("button", { name: "Compare samples", exact: true })
        .click()
      await expect(terminal).toContainText(`${id} task`, { timeout: 30_000 })
    } finally {
      server?.close()
      await app?.close()
      await new Promise((resolve) => models.close(resolve))
      await rm(dir, { recursive: true, force: true })
    }
  })
}
