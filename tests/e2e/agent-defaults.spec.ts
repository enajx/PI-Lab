import { execFile } from "node:child_process"
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  test,
} from "./fixtures/playwright"

const execFileAsync = promisify(execFile)
const desktop = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps", "desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string

/** Shipping UI/IPC/daemon/PTY with credential-free provider executables that print argv. */
test("Settings defaults reach new agents and a one-off provider leaves the project choice unchanged", async () => {
  test.skip(process.platform === "win32", "Fixture uses POSIX shell")
  test.setTimeout(90_000)
  const dataDir = await mkdtemp(join(tmpdir(), "pi-lab-agent-defaults-"))
  const repoDir = join(dataDir, "repo")
  const fixture = join(dataDir, "agent-fixture")
  let app: ElectronApplication | undefined
  try {
    await execFileAsync("git", ["init", "-b", "main", repoDir])
    // The synthetic project must not run the developer's global checkout hooks.
    await execFileAsync("git", ["-C", repoDir, "config", "core.hooksPath", "/dev/null"])
    await writeFile(join(repoDir, "notes.md"), "# Agent defaults fixture\n")
    await execFileAsync("git", ["-C", repoDir, "add", "."])
    await execFileAsync("git", [
      "-C",
      repoDir,
      "-c",
      "user.name=PI Lab Test",
      "-c",
      "user.email=test@pi-lab.local",
      "commit",
      "-m",
      "fixture",
    ])
    await writeFile(
      fixture,
      `#!/bin/sh
case "$*" in
  "debug models") echo '{"models":[{"slug":"listed-model","display_name":"Listed Model"}]}'; exit 0;;
  *--output-format*stream-json*) exit 1;;
esac
printf "ARG:%s\\n" "$@"
exec /bin/cat
`,
    )
    await chmod(fixture, 0o755)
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
      },
    })
    const window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    await window.getByTestId("nav-settings").click()
    await window.getByTestId("settings-nav-agents").click()
    for (const id of ["codex", "claude-code"]) {
      const executable = window.getByTestId(`settings-agent-executable-${id}`)
      await executable.fill(fixture)
      await executable.blur()
      await expect(window.getByText(`Detected: ${fixture}`).first()).toBeVisible()
    }
    await window.getByTestId("settings-default-agent").selectOption("codex")
    await expect
      .poll(() => window.evaluate(() => localStorage.getItem("pi-lab.defaultAgentId")))
      .toBe("codex")
    const permissions = window.getByTestId("settings-permission-codex")
    await expect(permissions).toHaveValue("approve-for-me")
    const choices = ["Ask for approval", "Approve for me", "Full Access", "Read Only"]
    await expect(permissions.locator("option")).toHaveText(choices)
    await expect(window.getByTestId("settings-permission-claude-code")).toHaveValue("auto")
    const terminalArgs = window.getByTestId("settings-default-terminal-args")
    await terminalArgs.fill("--yolo\n--fixture-arg\nlabel with spaces")
    await terminalArgs.blur()
    await window.getByTestId("settings-agent-model-codex").fill("fixture-model")
    await window.getByTestId("settings-agent-model-codex").blur()
    await window.getByTestId("settings-agent-effort-codex").selectOption("high")
    await permissions.selectOption("full")
    await expect(permissions).toHaveValue("full")
    await permissions.selectOption("approve-for-me")
    await expect(permissions).toHaveValue("approve-for-me")
    await window.getByTestId("settings-back").click()
    await window.getByTestId("project-item").click()
    await window.getByTestId("central-new-agent").click()
    await expect(window.getByTestId("start-custom-model")).toHaveValue("fixture-model")
    await expect(window.getByTestId("start-effort")).toHaveValue("high")
    await expect(
      window.getByTestId("start-model").getByRole("option", { name: "Listed Model" }),
    ).toHaveCount(1)
    await expect(window.getByTestId("start-permission")).toHaveValue("approve-for-me")
    await window.getByTestId("start-permission").selectOption("full")
    await expect(window.getByTestId("start-permission")).toHaveValue("full")
    const mode = window.getByTestId("start-permission")
    await expect(mode.locator("option")).toHaveText(choices)
    await expect(window.getByRole("combobox", { name: "Sandbox", exact: true })).toHaveCount(0)
    const chooser = window.getByTestId("new-agent-dialog")
    const remember = chooser.getByRole("checkbox", { name: "Remember choice" })
    await expect(remember).not.toBeChecked()
    await chooser.getByLabel("Claude Code").locator("..").click()
    await remember.check()
    await chooser.getByRole("button", { name: "Cancel" }).click()
    await window.getByTestId("central-new-agent").click()
    await expect(remember).not.toBeChecked()
    await expect(mode).toHaveValue("approve-for-me")
    await mode.selectOption("read-only")
    await window
      .getByTestId("new-agent-dialog")
      .getByRole("button", { name: "Start agent" })
      .click()
    await expect(window.locator('[data-testid="terminal"]:visible')).toContainText(
      "ARG:fixture-model",
    )
    await expect(window.locator('[data-testid="terminal"]:visible')).toContainText(
      'ARG:model_reasoning_effort="high"',
    )
    const terminal = window.locator('[data-testid="terminal"]:visible')
    await expect(terminal).toContainText("ARG:--fixture-arg")
    await expect(terminal).toContainText("ARG:label with spaces")
    await expect(terminal).toContainText("ARG:read-only")
    await expect(terminal).toContainText('ARG:approval_policy="on-request"')
    await expect(terminal).not.toContainText("dangerously-bypass")
    await expect(terminal).not.toContainText("ARG:--yolo")
    await window.getByTestId("nav-settings").click()
    await window.getByTestId("settings-nav-agents").click()
    const modelPermission = window.getByTestId("settings-permission-codex-fixture-model")
    await expect(modelPermission).toHaveValue("read-only")
    await expect(permissions).toHaveValue("approve-for-me")
    await modelPermission.selectOption("workspace-write")
    await expect(modelPermission).toHaveValue("workspace-write")
    await window.getByTestId("settings-back").click()
    await window.getByTestId("central-new-agent").click()
    await expect(mode).toHaveValue("workspace-write")
    await window.getByTestId("start-model").selectOption("listed-model")
    await expect(mode).toHaveValue("approve-for-me")
    await window.getByTestId("new-agent-dialog").getByLabel("Claude Code").locator("..").click()
    await expect(mode).toHaveValue("auto")
    await expect(mode.locator("option")).toHaveText([
      "Auto",
      "Manual",
      "Accept edits",
      "Plan",
      "Bypass permissions",
    ])
    await window
      .getByTestId("new-agent-dialog")
      .getByRole("button", { name: "Start agent" })
      .click()
    await expect(window.locator('[data-testid="terminal"]:visible')).toContainText(
      "ARG:--session-id",
    )
    await expect(window.locator('[data-testid="terminal"]:visible')).not.toContainText(
      "ARG:--dangerously-skip-permissions",
    )
    await expect(window.locator('[data-testid="terminal"]:visible')).not.toContainText(
      "ARG:--fixture-arg",
    )
    await window.getByTestId("central-new-agent").click()
    await window
      .getByTestId("new-agent-dialog")
      .getByRole("button", { name: "Start agent" })
      .click()
    await expect(window.locator('[data-testid="terminal"]:visible')).toContainText(
      "ARG:fixture-model",
    )
    await expect
      .poll(() => window.evaluate(() => localStorage.getItem("pi-lab.defaultAgentId")))
      .toBe("codex")
    await window.getByTestId("nav-settings").click()
    await window.getByTestId("settings-nav-agents").click()
    const sessionMode = window.getByTestId("settings-chat-mode")
    await sessionMode.selectOption("structured")
    await expect(sessionMode).toHaveValue("structured")
    await window.getByTestId("settings-back").click()
    await window.getByTestId("central-new-agent").click()
    await chooser.getByLabel("Claude Code").locator("..").click()
    await expect(chooser.getByTestId("start-chat")).toBeChecked()
    await chooser.getByTestId("start-terminal").check()
    await remember.check()
    await chooser.getByRole("button", { name: "Start agent" }).click()
    await window.getByTestId("nav-settings").click()
    await window.getByTestId("settings-nav-agents").click()
    await expect(window.getByTestId("settings-default-agent")).toHaveValue("claude-code")
    await expect(sessionMode).toHaveValue("terminal")
    await window.getByTestId("settings-back").click()
    await window.getByTestId("central-new-agent").click()
    await expect(chooser.getByLabel("Claude Code")).toBeChecked()
    await chooser.getByRole("button", { name: "Cancel" }).click()
    await window.getByTestId("nav-dashboard").click()
    await window
      .getByTestId("project-card-body")
      .click({ button: "right", position: { x: 24, y: 24 } })
    await window.getByTestId("project-card-menu-edit").click()
    await expect(window.getByTestId("edit-project-agent")).toHaveValue("")
    await window.getByTestId("edit-project-agent").selectOption("codex")
    await window.getByTestId("edit-project-save").click()
    await expect(window.getByTestId("edit-project-save")).toBeHidden()
    await window.getByTestId("project-item").click()
    await window.getByTestId("central-new-agent").click()
    await expect(chooser.getByLabel("Codex")).toBeChecked()
  } finally {
    if (app) {
      // The test-mode dialog responder answers the quit confirmation with Quit.
      await app.close()
    }
    await rm(dataDir, { recursive: true, force: true })
  }
})
