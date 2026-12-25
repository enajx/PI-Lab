import { execFile } from "node:child_process"
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { createServer, type Server } from "node:http"
import { createRequire } from "node:module"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "./fixtures/playwright"
import { savedItems } from "./fixtures/savedChat"
import { connectServer } from "./fixtures/serverClient"

const execFileAsync = promisify(execFile)
const here = dirname(fileURLToPath(import.meta.url))
const desktop = join(here, "..", "..", "apps", "desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string
const standInScript = join(here, "fixtures", "opencodeStandIn.cjs")

/** What the stand-in logged for one launch. */
interface Launch {
  argv: string[]
  config: { model?: string; plugins?: string[]; providers?: Record<string, unknown> }
  key: string | null
}

/**
 * OpenCode as a PI Lab agent, through the built app (hidden windows, own data
 * folder and daemon socket in a temp folder). OpenCode is a stand-in
 * (fixtures/opencodeStandIn.cjs, run by this test's Node): it loads PI Lab's
 * state plugin from the inline config as OpenCode does, keeps its session in a
 * SQLite file with OpenCode's tables and draws OpenCode's input box. The
 * provider is a stand-in OpenAI-style server on localhost (its model list).
 * No real OpenCode, provider or key.
 */
test("OpenCode: install help, provider and model from the setup wizard, a session with the chat view", async () => {
  test.skip(process.platform === "win32", "Stand-in agent and daemon cleanup are POSIX")
  test.setTimeout(240_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pl-oc-")))
  const repoDir = join(dataDir, "repo")
  // Named "opencode": the test-mode setup check answers for commands with that name.
  const standIn = join(dataDir, "bin", "opencode")
  const log = join(dataDir, "stand-in.log")
  const authorizations: (string | undefined)[] = []
  const models: Server = createServer((request, response) => {
    authorizations.push(request.headers.authorization)
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify({ data: [{ id: "stand-in-coder" }, { id: "stand-in-large" }] }))
  })
  await new Promise<void>((resolve) => models.listen(0, "127.0.0.1", resolve))
  const providerUrl = `http://127.0.0.1:${(models.address() as AddressInfo).port}/v1`
  let app: ElectronApplication | null = null
  try {
    await execFileAsync("git", ["init", "-b", "main", repoDir])
    await writeFile(join(repoDir, "notes.md"), "# Notes\n")
    await mkdir(dirname(standIn), { recursive: true })
    await writeFile(standIn, `#!/bin/sh\nexec '${process.execPath}' '${standInScript}' "$@"\n`)
    await chmod(standIn, 0o755)

    app = await electron.launch({
      executablePath: electronPath,
      args: [join(desktop, "out", "main", "index.js")],
      env: {
        ...process.env,
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        PI_LAB_DATA_DIR: dataDir,
        PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
        PI_LAB_TEST_OPEN_PROJECT: repoDir,
        OPENCODE_DB: join(dataDir, "opencode.db"),
        STAND_IN_LOG: log,
      },
    })
    const window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    const pinned = connectServer(dataDir)
    // First not installed: the wizard says how to install it.
    await pinned.client.settings.updateAgents.mutate({
      executableOverrides: { opencode: join(dataDir, "missing", "opencode") },
    })

    // (a) Settings: not found, with how to install it.
    await window.getByTestId("nav-settings").click()
    await window.getByTestId("settings-nav-agents").click()
    await expect(window.getByTestId("settings-agent-install-opencode")).toContainText(
      "npm install -g @opencode/cli",
    )
    await window.getByTestId("settings-back").click()

    // (a) Setup wizard: OpenCode is detected like the other agents.
    await window.keyboard.press("ControlOrMeta+p")
    await window.getByTestId("command-palette-input").fill("Run first-launch setup")
    await window.locator('[data-command-id="open-first-run-setup"]').click()
    await expect(window.getByTestId("first-run-setup")).toBeVisible({ timeout: 30_000 })
    const install = window.getByTestId("setup-install-opencode")
    await expect(window.getByTestId("setup-install-show-opencode")).toBeVisible({ timeout: 30_000 })
    await expect(install).toHaveCount(0)
    await window.getByTestId("setup-install-show-opencode").click()
    await expect(install).toContainText("npm install -g @opencode/cli", { timeout: 30_000 })
    await window.keyboard.press("Escape")
    await expect(install).toHaveCount(0)
    await pinned.client.settings.updateAgents.mutate({ executableOverrides: { opencode: standIn } })
    await window.getByRole("button", { name: "Recheck" }).click()
    await expect(window.getByTestId("setup-install-show-opencode")).toHaveCount(0, {
      timeout: 30_000,
    })

    // (b), (c) Provider: Custom with an address, a key saved in PI Lab, a model from its list.
    await window.getByTestId("setup-auth-opencode-api-key").click()
    await window.getByLabel("OpenCode provider").selectOption("custom")
    const address = window.getByLabel("OpenCode provider address")
    await address.fill(providerUrl)
    await address.blur()
    await window.getByLabel("Custom API key").fill("test-provider-key")
    await window.getByTestId("provider-key-save-opencode").click()
    const model = window.getByLabel("OpenCode model")
    await expect
      .poll(async () =>
        window
          .locator(`datalist#${await model.getAttribute("list")} option`)
          .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value)),
      )
      .toEqual(["stand-in-coder", "stand-in-large"])
    // Read again with the key once it is saved (Custom also lists without a key).
    await expect.poll(() => authorizations).toContain("Bearer test-provider-key")
    await model.fill("stand-in-coder")
    await model.blur()
    await expect(window.getByTestId("setup-auth-opencode-api-key")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await window.getByTestId("first-run-setup-finish").click()
    await expect(window.getByTestId("first-run-setup")).toHaveCount(0)
    pinned.close()

    // (d) A session from the project's agent chooser, with the chosen provider and model.
    await window.evaluate(() => localStorage.setItem("pi-lab.terminalChat", "true"))
    await window.getByTestId("project-item").click()
    await startAgent(window, "OpenCode")
    const terminal = window.locator('[data-testid="terminal"]:visible')
    await expect(terminal).toContainText("OpenCode stand-in", { timeout: 20_000 })
    const launch = JSON.parse((await readFile(log, "utf8")).trim().split("\n")[0] ?? "{}") as Launch
    expect(launch.key).toBe("test-provider-key")
    expect(JSON.stringify(launch.argv)).not.toContain("test-provider-key")
    expect(JSON.stringify(launch.config)).not.toContain("test-provider-key")
    expect(launch.config.model).toBe("pi-lab-custom/stand-in-coder")
    expect(launch.config.providers?.["pi-lab-custom"]).toMatchObject({
      settings: { baseURL: providerUrl, apiKey: "{env:PI_LAB_PROVIDER_API_KEY}" },
    })
    expect(launch.argv).toEqual(expect.arrayContaining(["--standalone", "--session"]))
    expect(launch.argv).not.toContain("--auto")

    // (e) Chat view from OpenCode's session database; states from PI Lab's plugin.
    await window.getByTestId("session-view-chat").click()
    const chat = window.getByTestId("chat-view")
    await send(window, "hello")
    await expect(chat.getByTestId("chat-assistant").last()).toHaveText("Hello from the stand-in")
    await expect
      .poll(() => savedItems(dataDir).map((row) => row.text))
      .toContain("Hello from the stand-in")
    const Database = createRequire(join(desktop, "package.json"))("better-sqlite3")
    const db = new Database(join(dataDir, "chats.db"), { readonly: true })
    try {
      expect(
        db.prepare("SELECT working_dir FROM chats WHERE agent_id='opencode'").pluck().get(),
      ).toBe(repoDir)
    } finally {
      db.close()
    }
    await expect(chat.getByTestId("chat-user").last()).toHaveText("hello")
    await expect(chat.getByTestId("chat-state")).toHaveText("Done")
    const work = chat.getByTestId("chat-work").last()
    await work.getByRole("button").click()
    await expect(work).toContainText("notes.md")

    // A permission OpenCode asks for: waiting, then working on and done after the answer.
    await send(window, "ask")
    await expect(chat.getByTestId("chat-state")).toHaveText("Waiting for you")
    await window.getByTestId("session-view-terminal").click()
    await terminal.locator(".xterm-helper-textarea").focus()
    await window.keyboard.type("y")
    await window.getByTestId("session-view-chat").click()
    await expect(chat.getByTestId("chat-assistant").last()).toHaveText("Command done")
    await expect(chat.getByTestId("chat-state")).toHaveText("Done")

    // Settings shows the same choice.
    await window.getByTestId("nav-settings").click()
    await window.getByTestId("settings-nav-agents").click()
    await expect(window.getByTestId("settings-agent-auth-opencode")).toHaveValue("api-key")
    await expect(window.getByTestId("provider-fields-opencode")).toBeVisible()
    await expect(window.getByLabel("OpenCode model")).toHaveValue("stand-in-coder")
  } finally {
    await app?.close()
    await new Promise((resolve) => models.close(resolve))
    await rm(dataDir, { recursive: true, force: true })
  }
})

async function startAgent(window: Page, label: string): Promise<void> {
  await window.getByTestId("central-add-menu").click()
  await window.getByTestId("central-add-agent").click()
  const chooser = window.getByTestId("new-agent-dialog")
  await chooser.getByLabel(label).locator("..").click()
  await chooser.getByRole("button", { name: "Start agent" }).click()
  await expect(chooser).toBeHidden()
}

async function send(window: Page, text: string): Promise<void> {
  const input = window.getByTestId("chat-input")
  await input.fill(text)
  await input.press("Enter")
}
