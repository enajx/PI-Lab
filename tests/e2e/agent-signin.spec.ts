import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Locator,
  type Page,
  test,
} from "./fixtures/playwright"
import { connectServer } from "./fixtures/serverClient"

const here = dirname(fileURLToPath(import.meta.url))
const desktop = join(here, "..", "..", "apps", "desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string
const standInScript = join(here, "fixtures", "agentLoginStandIn.sh")

/**
 * Sign in and Install for the agent CLIs, through the built app (hidden
 * windows, own data folder and daemon socket in a temp folder). The four CLIs
 * are stand-ins (fixtures/agentLoginStandIn.sh) named claude, codex, agy and
 * opencode in a folder the test-mode setup checks run for real
 * (PI_LAB_TEST_STAND_IN_DIR); their login asks for a pasted code. The Install
 * button runs PI_LAB_TEST_INSTALL_COMMAND, which copies the codex stand-in in
 * place. No real CLI, login, installer or network.
 */
test("Sign in and Install: wizard and Settings run commands, title bar shows available agents", async () => {
  test.skip(process.platform === "win32", "Stand-in CLIs and daemon cleanup are POSIX")
  test.setTimeout(240_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pl-si-")))
  const bin = join(dataDir, "bin")
  const stateDir = join(dataDir, "state")
  await mkdir(bin, { recursive: true })
  await mkdir(stateDir, { recursive: true })
  await mkdir(join(bin, "ChatGPT.app"))
  // Codex starts missing; Install copies it in place.
  for (const name of ["claude", "agy", "opencode"]) {
    await copyFile(standInScript, join(bin, name))
    await chmod(join(bin, name), 0o755)
  }
  const installCommand = `echo "Installing the stand-in"; cp '${standInScript}' '${join(bin, "codex")}' && chmod +x '${join(bin, "codex")}' && echo "Installed."`
  let app: ElectronApplication | null = null
  try {
    app = await electron.launch({
      executablePath: electronPath,
      args: [join(desktop, "out", "main", "index.js")],
      env: {
        ...process.env,
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        PI_LAB_DATA_DIR: dataDir,
        PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
        PI_LAB_TEST_STAND_IN_DIR: bin,
        PI_LAB_TEST_INSTALL_COMMAND: installCommand,
        STAND_IN_STATE: stateDir,
      },
    })
    const window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    const pinned = connectServer(dataDir)
    await pinned.client.settings.updateAgents.mutate({
      executableOverrides: {
        "claude-code": join(bin, "claude"),
        codex: join(bin, "codex"),
        gemini: join(bin, "agy"),
        opencode: join(bin, "opencode"),
      },
    })
    pinned.close()

    // The desktop app alone cannot run a terminal session.
    await window.reload()
    await window.getByTestId("agent-status-control").click()
    const panel = window.getByTestId("agent-status-panel")
    await expect(panel).not.toContainText("Set up new agents")
    await expect(panel).not.toContainText("Checking agents")
    await expect(panel).not.toContainText(/ChatGPT|Codex|Claude Code|Sign in needed|Install/)
    const settings = panel.getByRole("button", { name: "Agents & worktrees" })
    await settings.click()
    await window.getByTestId("settings-agent-install-run-codex").click()
    await expect(result(window)).toContainText("Codex is installed. Sign in next.", {
      timeout: 30_000,
    })
    await window.getByTestId("agent-run-close").click()

    // Remove only our stand-in so the wizard can exercise Install independently.
    await rm(join(bin, "codex"))
    await window.reload()
    await window.getByTestId("agent-status-control").click()
    await settings.click()
    await window.getByTestId("settings-run-setup").click()
    await expect(window.getByTestId("first-run-setup")).toBeVisible({ timeout: 30_000 })
    await window.getByTestId("setup-sign-in-claude-code").click({ timeout: 30_000 })
    await pasteCode(window, "test-code")
    await expect(result(window)).toContainText("Signed in to Claude Code.", { timeout: 30_000 })
    await window.getByTestId("agent-run-done").click()
    await expect(window.getByTestId("agent-run-dialog")).toHaveCount(0)
    await expect(window.getByTestId("setup-sign-in-claude-code")).toHaveCount(0, {
      timeout: 30_000,
    })

    // Setup wizard: Codex is missing, so it explains, installs, then signs in.
    const help = window.getByTestId("setup-install-codex")
    await expect(help).toHaveCount(0)
    await expect(window.getByTestId("setup-agy-hooks-row")).toHaveCount(0)
    await expect(window.getByTestId("setup-import-claude-code")).toHaveText("Import threads")
    await expect(window.getByTestId("setup-import-codex")).toHaveCount(0)
    await window.getByTestId("setup-install-show-codex").click()
    await expect(help).toContainText("Codex is OpenAI's coding agent for the terminal.")
    await expect(help).toContainText("curl -fsSL https://chatgpt.com/codex/install.sh | sh")
    await window.getByTestId("setup-install-run-codex").click()
    await expect(dialog(window)).toContainText("Installed.", { timeout: 30_000 })
    await expect(result(window)).toContainText("Codex is installed. Sign in next.", {
      timeout: 30_000,
    })
    await window.getByTestId("agent-run-sign-in").click()
    await pasteCode(window, "test-code")
    await expect(result(window)).toContainText("Signed in to Codex.", { timeout: 30_000 })
    await window.getByTestId("agent-run-done").click()
    await expect(help).toHaveCount(0, { timeout: 30_000 })
    await window.getByTestId("first-run-setup-finish").click()
    await expect(window.getByTestId("first-run-setup")).toHaveCount(0)

    // The title bar only lists agents that can run. Use the wrench for Gemini.
    await window.getByTestId("agent-status-control").click()
    await expect(panel).toContainText("Claude Code", { timeout: 30_000 })
    await expect(panel).toContainText("Codex")
    await expect(panel).not.toContainText(/Gemini|OpenCode|Sign in needed|Set up new agents/)
    await settings.click()
    await window.getByTestId("settings-agent-sign-in-gemini").click({ timeout: 30_000 })
    await pasteCode(window, "wrong-code")
    await expect(result(window)).toContainText("Gemini is still not signed in.", {
      timeout: 30_000,
    })
    await window.getByTestId("agent-run-retry").click()
    await pasteCode(window, "test-code")
    await expect(result(window)).toContainText("Signed in to Gemini.", { timeout: 30_000 })
    await window.getByTestId("agent-run-done").click()
    await expect(window.getByTestId("settings-agent-sign-in-gemini")).toHaveCount(0, {
      timeout: 30_000,
    })
    // Settings: OpenCode's row offers Sign in.
    await window.getByTestId("settings-agent-sign-in-opencode").click({ timeout: 30_000 })
    await pasteCode(window, "test-code")
    await expect(result(window)).toContainText("Signed in to OpenCode.", { timeout: 30_000 })
    await window.getByTestId("agent-run-done").click()
    await expect(window.getByTestId("settings-agent-sign-in-opencode")).toHaveCount(0, {
      timeout: 30_000,
    })

    // Each run was the CLI's own login command.
    expect((await readFile(join(stateDir, "logins"), "utf8")).trim().split("\n")).toEqual([
      "claude auth login",
      "codex login",
      "agy login",
      "agy login",
      "opencode auth login --standalone",
    ])
  } finally {
    await app?.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

function dialog(window: Page): Locator {
  return window.getByTestId("agent-run-dialog")
}

function result(window: Page): Locator {
  return window.getByTestId("agent-run-result")
}

/** Wait for the stand-in's prompt in the window's terminal, then type a code and Enter. */
async function pasteCode(window: Page, code: string): Promise<void> {
  // The run has started (a new run replaces the ended one's terminal).
  await expect(result(window)).toContainText("Running.", { timeout: 30_000 })
  const terminal = dialog(window).getByTestId("terminal")
  await expect(terminal).toContainText("Paste code here if prompted", { timeout: 30_000 })
  await terminal.locator(".xterm-helper-textarea").focus()
  await window.keyboard.type(code)
  await window.keyboard.press("Enter")
}
