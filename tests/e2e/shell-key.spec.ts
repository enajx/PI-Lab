import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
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
import { connectServer, processAlive, readServerDiscovery } from "./fixtures/serverClient"

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string
const execFileAsync = promisify(execFile)

let dataDir = ""
let repoDir = ""
let app: ElectronApplication | null = null

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-shellkey-"))
  repoDir = join(await realpath(dataDir), "repo")
  await execFileAsync("git", ["init", "-b", "main", repoDir])
  await writeFile(join(repoDir, "README.md"), "# fixture\n")
  await execFileAsync("git", ["-C", repoDir, "add", "."])
  await execFileAsync("git", [
    "-C",
    repoDir,
    "-c",
    "user.email=t@example.invalid",
    "-c",
    "user.name=t",
    "commit",
    "-m",
    "init",
  ])
})

test.afterEach(async () => {
  if (app) await app.close().catch(() => undefined)
  app = null
  const discovery = readServerDiscovery(dataDir)
  if (discovery && processAlive(discovery.pid)) {
    const { client, close } = connectServer(dataDir)
    await client.server.stop.mutate({ stopAgents: true }).catch(() => undefined)
    close()
    await expect.poll(() => processAlive(discovery.pid), { timeout: 15_000 }).toBe(false)
  }
  await rm(dataDir, { recursive: true, force: true })
})

/** A scratch ZDOTDIR whose .zshenv exports fake keys, like a user's shell startup file. */
async function loginShellWith(lines: string[]): Promise<string> {
  const zdot = join(dataDir, "zdot")
  await mkdir(zdot)
  await writeFile(join(zdot, ".zshenv"), `${lines.join("\n")}\n`)
  return zdot
}

async function launch(zdot: string, firstRun: boolean): Promise<ElectronApplication> {
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    SHELL: "/bin/zsh",
    ZDOTDIR: zdot,
    PI_LAB_TEST_MODE: "1",
    PI_LAB_TEST_HIDE_WINDOWS: "1",
    PI_LAB_DATA_DIR: dataDir,
    PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
  }
  // The test machine's own keys must not leak in: only the login shell file sets them.
  for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"])
    delete env[name]
  if (firstRun) env.PI_LAB_TEST_FIRST_RUN = "1"
  else env.PI_LAB_TEST_OPEN_PROJECT = repoDir
  return electron.launch({ executablePath: ELECTRON_PATH, args: [MAIN_ENTRY], env })
}

/** A stand-in agent that writes the environment it was started with to ENV_SEEN.txt in the data folder. */
async function fakeAgent(): Promise<string> {
  const script = join(dataDir, "fake-claude.sh")
  await writeFile(
    script,
    `#!/bin/sh\nenv > "${dataDir}/ENV_SEEN.tmp"\nmv "${dataDir}/ENV_SEEN.tmp" "${dataDir}/ENV_SEEN.txt"\nexec /bin/cat\n`,
  )
  await chmod(script, 0o755)
  return script
}

async function seenEnv(): Promise<string> {
  const seen = join(dataDir, "ENV_SEEN.txt")
  await expect.poll(() => existsSync(seen), { timeout: 30_000 }).toBe(true)
  const text = await readFile(seen, "utf8")
  await rm(seen)
  return text
}

test("setup wizard: the warning button names the variables, points to API key, and 'Don't show again' works", async () => {
  test.setTimeout(120_000)
  const zdot = await loginShellWith([
    "export ANTHROPIC_API_KEY=fake-shell-anthropic",
    "export OPENAI_API_KEY=fake-shell-openai",
  ])
  app = await launch(zdot, true)
  const window = await app.firstWindow()
  await expect(window.getByTestId("first-run-setup")).toBeVisible({ timeout: 30_000 })

  await window.getByTestId("setup-shell-key-warning-claude-code-show").click({ timeout: 30_000 })
  const claude = window.getByTestId("setup-shell-key-warning-claude-code")
  await expect(claude).toContainText("ANTHROPIC_API_KEY")
  await expect(claude).toContainText("sign-in to API key")
  await expect(claude).not.toContainText("fake-shell-anthropic")
  await window.keyboard.press("Escape")
  await expect(claude).toHaveCount(0)
  await expect(window.getByTestId("setup-shell-key-warning-gemini-show")).toHaveCount(0)

  // Another sign-in choice on the card hides the warning, and Subscription shows it again.
  const codex = window.getByTestId("setup-shell-key-warning-codex-show")
  await window.getByTestId("setup-auth-codex-other-provider").click()
  await expect(codex).toHaveCount(0)
  await window.getByTestId("setup-auth-codex-subscription").click()
  await codex.click()
  await window.getByTestId("setup-shell-key-warning-codex-dismiss").click()
  await expect(codex).toHaveCount(0)
  await expect(window.getByTestId("setup-shell-key-warning-codex")).toHaveCount(0)
  await expect(window.getByTestId("setup-auth-codex-subscription")).toHaveAttribute(
    "aria-pressed",
    "true",
  )
})

test('Settings and agent start: warning in both, the agent starts without the key, then with it when "Use my shell\'s settings" was saved earlier', async () => {
  test.setTimeout(180_000)
  const zdot = await loginShellWith([
    "export ANTHROPIC_API_KEY=fake-shell-anthropic",
    "export OPENAI_API_KEY=fake-shell-openai",
  ])
  const script = await fakeAgent()
  app = await launch(zdot, false)
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  const { client, close } = connectServer(dataDir)
  await client.settings.updateAgents.mutate({ executableOverrides: { "claude-code": script } })

  // Settings: the warning is next to the choice; "Don't show again" for Codex hides it.
  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-agents").click()
  const claudeSettings = window.getByTestId("settings-shell-key-warning-claude-code")
  await expect(claudeSettings).toContainText("ANTHROPIC_API_KEY", { timeout: 30_000 })
  await expect(claudeSettings).not.toContainText("fake-shell-anthropic")
  // Changing the sign-in choice with the dropdown hides the warning, and choosing Subscription shows it again.
  await window.getByTestId("settings-agent-auth-claude-code").selectOption("api-key")
  await expect(claudeSettings).toHaveCount(0)
  await window.getByTestId("settings-agent-auth-claude-code").selectOption("subscription")
  await expect(claudeSettings).toContainText("ANTHROPIC_API_KEY")
  await window.getByTestId("settings-shell-key-warning-codex-dismiss").click()
  await expect(window.getByTestId("settings-shell-key-warning-codex")).toHaveCount(0)
  await window.getByTestId("settings-back").click()

  // Start: the notice names the variables, and the agent runs without the key.
  await window.getByTestId("project-item").click()
  await window.getByTestId("central-new-agent").click()
  await window.getByTestId("new-agent-dialog").getByRole("button", { name: "Start agent" }).click()
  const notice = window.getByTestId("central-shell-key-notice")
  await expect(notice).toContainText("ANTHROPIC_API_KEY", { timeout: 30_000 })
  await expect(notice).not.toContainText("fake-shell-anthropic")
  const subscriptionEnv = await seenEnv()
  expect(subscriptionEnv).not.toContain("ANTHROPIC_API_KEY")
  expect(subscriptionEnv).toContain("PI_LAB_TEST_MODE=1")

  // An agent with the older "Use my shell's settings" choice saved still starts with the key.
  await expect(notice).toContainText("sign-in to API key")
  await client.settings.updateAgents.mutate({
    launchDefaults: { "claude-code": { authMethod: "shell-key" } },
  })
  await window.getByTestId("central-new-agent").click()
  await window.getByTestId("new-agent-dialog").getByRole("button", { name: "Start agent" }).click()
  expect(await seenEnv()).toContain("ANTHROPIC_API_KEY=fake-shell-anthropic")
  await expect(window.getByTestId("central-shell-key-notice")).toHaveCount(0)

  // "Don't show again" in the start notice: switch back to Subscription first.
  await client.settings.updateAgents.mutate({
    launchDefaults: { "claude-code": { authMethod: "subscription" } },
  })
  await window.getByTestId("central-new-agent").click()
  await window.getByTestId("new-agent-dialog").getByRole("button", { name: "Start agent" }).click()
  await expect(window.getByTestId("central-shell-key-notice")).toBeVisible({ timeout: 30_000 })
  expect(await seenEnv()).not.toContain("ANTHROPIC_API_KEY")
  await window.getByTestId("central-shell-key-notice-dismiss").click()
  await expect(window.getByTestId("central-shell-key-notice")).toHaveCount(0)
  await window.getByTestId("central-new-agent").click()
  await window.getByTestId("new-agent-dialog").getByRole("button", { name: "Start agent" }).click()
  expect(await seenEnv()).not.toContain("ANTHROPIC_API_KEY")
  await expect(window.getByTestId("central-shell-key-notice")).toHaveCount(0)
  close()
})

test("Use my shell's settings with nothing set in the login shell: the launch fails with a clear message", async () => {
  test.setTimeout(120_000)
  const zdot = await loginShellWith(["export VERIFY_LOGIN_SHELL=1"])
  const script = await fakeAgent()
  app = await launch(zdot, false)
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  const { client, close } = connectServer(dataDir)
  await client.settings.updateAgents.mutate({
    executableOverrides: { "claude-code": script },
    launchDefaults: { "claude-code": { authMethod: "shell-key" } },
  })
  await window.getByTestId("project-item").click()
  await window.getByTestId("central-new-agent").click()
  await window.getByTestId("new-agent-dialog").getByRole("button", { name: "Start agent" }).click()
  await expect(window.getByTestId("central-error")).toContainText("your shell's settings", {
    timeout: 30_000,
  })
  await expect(window.getByTestId("project-view").getByTestId("central-error")).toHaveCount(0)
  await expect(window.getByTestId("new-agent-error")).toHaveCount(0)
  await window.getByTestId("central-error").getByRole("button", { name: "Dismiss" }).click()
  await expect(window.getByTestId("central-error")).toBeHidden()
  expect(existsSync(join(dataDir, "ENV_SEEN.txt"))).toBe(false)
  close()
})

test("Use my shell's settings: a Bedrock-only shell works, and a variable added to the startup file later is picked up", async () => {
  test.setTimeout(180_000)
  const zdot = await loginShellWith(["export CLAUDE_CODE_USE_BEDROCK=1", "export AWS_PROFILE=fake"])
  const script = await fakeAgent()
  app = await launch(zdot, false)
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  const { client, close } = connectServer(dataDir)
  await client.settings.updateAgents.mutate({
    executableOverrides: { "claude-code": script },
    launchDefaults: { "claude-code": { authMethod: "shell-key" } },
  })

  // (a) Only routing variables in the shell: the launch works and passes them through.
  await window.getByTestId("project-item").click()
  await window.getByTestId("central-new-agent").click()
  await window.getByTestId("new-agent-dialog").getByRole("button", { name: "Start agent" }).click()
  const bedrockEnv = await seenEnv()
  expect(bedrockEnv).toContain("CLAUDE_CODE_USE_BEDROCK=1")
  expect(bedrockEnv).not.toContain("ANTHROPIC_API_KEY")

  // (b) A key is added to the startup file while the app runs. On Subscription the
  // Settings warning shows it when Settings is opened again, with no restart.
  await client.settings.updateAgents.mutate({
    launchDefaults: { "claude-code": { authMethod: "subscription" } },
  })
  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-agents").click()
  await expect(window.getByTestId("settings-shell-key-warning-claude-code")).toContainText(
    "CLAUDE_CODE_USE_BEDROCK",
    { timeout: 30_000 },
  )
  await expect(window.getByTestId("settings-shell-key-warning-claude-code")).not.toContainText(
    "ANTHROPIC_API_KEY",
  )
  await window.getByTestId("settings-back").click()
  await writeFile(
    join(zdot, ".zshenv"),
    "export CLAUDE_CODE_USE_BEDROCK=1\nexport ANTHROPIC_API_KEY=fake-added-later\n",
  )
  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-agents").click()
  await expect(window.getByTestId("settings-shell-key-warning-claude-code")).toContainText(
    "ANTHROPIC_API_KEY",
    { timeout: 30_000 },
  )

  // The shell choice with only the new key (Bedrock removed from the file): the
  // next launch reads the shell and has the key. First remove everything, so the
  // cache is stale in the other direction too.
  await client.settings.updateAgents.mutate({
    launchDefaults: { "claude-code": { authMethod: "shell-key" } },
  })
  await window.getByTestId("settings-back").click()
  await window.getByTestId("central-new-agent").click()
  await window.getByTestId("new-agent-dialog").getByRole("button", { name: "Start agent" }).click()
  const laterEnv = await seenEnv()
  expect(laterEnv).toContain("ANTHROPIC_API_KEY=fake-added-later")
  close()
})
