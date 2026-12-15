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
import { connectServer } from "./fixtures/serverClient"

const execFileAsync = promisify(execFile)
const here = dirname(fileURLToPath(import.meta.url))
const desktop = join(here, "..", "..", "apps", "desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string
const standInScript = join(here, "fixtures", "providerEnvStandIn.cjs")

/** What the stand-in logged for one launch. */
interface Launch {
  name: string
  argv: string[]
  env: Record<string, string>
}

/**
 * "Other provider" for Claude Code and Codex, through the built app (hidden
 * windows, own data folder and daemon socket in a temp folder). Both agents
 * are stand-ins (fixtures/providerEnvStandIn.cjs) that log the argv and
 * provider variables they get. The provider is a stand-in model list server
 * on localhost, used as a Custom provider. No real agent, provider or key.
 */
test("Other provider: Claude Code from the setup wizard, Codex from Settings, each session gets its provider", async () => {
  test.skip(process.platform === "win32", "Stand-in agents and daemon cleanup are POSIX")
  test.setTimeout(240_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pl-op-")))
  const repoDir = join(dataDir, "repo")
  const log = join(dataDir, "stand-in.log")
  const authorizations: (string | undefined)[] = []
  const models: Server = createServer((request, response) => {
    authorizations.push(request.headers.authorization)
    if (request.url !== "/v1/models") {
      response.writeHead(404)
      response.end()
      return
    }
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify({ data: [{ id: "stand-in-coder" }, { id: "stand-in-large" }] }))
  })
  await new Promise<void>((resolve) => models.listen(0, "127.0.0.1", resolve))
  const origin = `http://127.0.0.1:${(models.address() as AddressInfo).port}`
  let app: ElectronApplication | null = null
  try {
    await execFileAsync("git", ["init", "-b", "main", repoDir])
    await writeFile(join(repoDir, "notes.md"), "# Notes\n")
    const standIns: Record<string, string> = {}
    for (const name of ["claude", "codex"]) {
      // Named like the real commands: the test-mode setup check answers for those names.
      const path = join(dataDir, "bin", name)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(
        path,
        `#!/bin/sh\nexec '${process.execPath}' '${standInScript}' ${name} "$@"\n`,
      )
      await chmod(path, 0o755)
      standIns[name] = path
    }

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
        STAND_IN_LOG: log,
      },
    })
    const window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    const pinned = connectServer(dataDir)
    await pinned.client.settings.updateAgents.mutate({
      executableOverrides: { "claude-code": standIns.claude ?? "", codex: standIns.codex ?? "" },
    })
    pinned.close()

    // Claude Code in the setup wizard: Other provider, Custom with an
    // Anthropic-style address, a key, a model from the list.
    await window.keyboard.press("ControlOrMeta+p")
    await window.getByTestId("command-palette-input").fill("Run first-launch setup")
    await window.locator('[data-command-id="open-first-run-setup"]').click()
    await expect(window.getByTestId("first-run-setup")).toBeVisible({ timeout: 30_000 })
    await window.getByTestId("setup-auth-claude-code-other-provider").click()
    await window.getByLabel("Claude Code provider").selectOption("custom")
    const claudeAddress = window.getByLabel("Claude Code provider address")
    await claudeAddress.fill(origin)
    await claudeAddress.blur()
    await window.getByLabel("Custom API key").fill("test-claude-key")
    await window.getByTestId("provider-key-save-claude-code").click()
    await expect(window.getByTestId("provider-key-remove-claude-code")).toBeVisible()
    await expect.poll(() => authorizations).toContain("Bearer test-claude-key")
    await pickModel(window, "Claude Code model", "stand-in-coder")
    await expect(window.getByTestId("setup-auth-claude-code-other-provider")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await window.getByTestId("first-run-setup-finish").click()
    await expect(window.getByTestId("first-run-setup")).toHaveCount(0)

    // Codex in Settings: Other provider, Custom with an OpenAI-style address.
    // A key saved by mistake is removed, then the right one saved.
    await window.getByTestId("nav-settings").click()
    await window.getByTestId("settings-nav-agents").click()
    await window.getByTestId("settings-agent-auth-codex").selectOption("other-provider")
    await window.getByLabel("Codex provider").selectOption("custom")
    const codexAddress = window.getByLabel("Codex provider address")
    await codexAddress.fill(`${origin}/v1`)
    await codexAddress.blur()
    const codexFields = window.getByTestId("provider-fields-codex")
    await codexFields.getByLabel("Custom API key").fill("wrong-key")
    await window.getByTestId("provider-key-save-codex").click()
    await window.getByTestId("provider-key-remove-codex").click()
    await codexFields.getByLabel("Custom API key").fill("test-codex-key")
    await window.getByTestId("provider-key-save-codex").click()
    await expect(window.getByTestId("provider-key-remove-codex")).toBeVisible()
    await pickModel(window, "Codex model", "stand-in-large")
    // Claude Code's choice from the wizard shows in Settings too.
    await expect(window.getByTestId("settings-agent-auth-claude-code")).toHaveValue(
      "other-provider",
    )
    await expect(window.getByLabel("Claude Code model")).toHaveValue("stand-in-coder")
    await window.getByTestId("settings-back").click()

    // A session of each, from the project's agent chooser.
    await window.getByTestId("project-item").click()
    await startAgent(window, "Claude Code")
    const terminal = window.locator('[data-testid="terminal"]:visible')
    await expect(terminal).toContainText("claude stand-in ready", { timeout: 20_000 })
    await startAgent(window, "Codex")
    await expect(window.locator('[data-testid="terminal"]:visible')).toContainText(
      "codex stand-in ready",
      { timeout: 20_000 },
    )
    const launches = (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Launch)
    const claude = launches.find((launch) => launch.name === "claude")
    const codex = launches.find((launch) => launch.name === "codex")
    expect(claude?.env).toMatchObject({
      ANTHROPIC_BASE_URL: origin,
      ANTHROPIC_AUTH_TOKEN: "test-claude-key",
      ANTHROPIC_MODEL: "stand-in-coder",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "stand-in-coder",
      CLAUDE_CODE_SUBAGENT_MODEL: "stand-in-coder",
    })
    expect(claude?.env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(codex?.env.PI_LAB_PROVIDER_API_KEY).toBe("test-codex-key")
    expect(codex?.argv).toEqual(
      expect.arrayContaining([
        "-c",
        `model_providers.pi-lab={ name = "Custom (PI Lab)", base_url = "${origin}/v1", env_key = "PI_LAB_PROVIDER_API_KEY" }`,
        'model_provider="pi-lab"',
        "--model",
        "stand-in-large",
      ]),
    )
    const all = JSON.stringify(launches.map((launch) => launch.argv))
    expect(all).not.toContain("test-claude-key")
    expect(all).not.toContain("test-codex-key")
    expect(JSON.stringify(launches)).not.toContain("wrong-key")
  } finally {
    await app?.close()
    await new Promise((resolve) => models.close(resolve))
    await rm(dataDir, { recursive: true, force: true })
  }
})

/** Wait for the model list, then type one of its models. */
async function pickModel(window: Page, label: string, model: string): Promise<void> {
  const field = window.getByLabel(label)
  await expect
    .poll(async () =>
      window
        .locator(`datalist#${await field.getAttribute("list")} option`)
        .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value)),
    )
    .toEqual(["stand-in-coder", "stand-in-large"])
  await field.fill(model)
  await field.blur()
  await expect(field).toHaveValue(model)
}

async function startAgent(window: Page, label: string): Promise<void> {
  await window.getByTestId("central-add-menu").click()
  await window.getByTestId("central-add-agent").click()
  const chooser = window.getByTestId("new-agent-dialog")
  await chooser.getByLabel(label).locator("..").click()
  await chooser.getByRole("button", { name: "Start agent" }).click()
  await expect(chooser).toBeHidden()
}
