import { execFile } from "node:child_process"
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { _electron as electron, expect, test } from "./fixtures/playwright"
import { connectServer } from "./fixtures/serverClient"

const here = dirname(fileURLToPath(import.meta.url))
const desktop = join(here, "../../apps/desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string

/** Real desktop app and chat, with a Codex stand-in that reports context, limits and reset times. */
test("the footer shows a session's usage and reset times beside long names, or its own bar when hidden", async () => {
  test.skip(process.platform === "win32", "POSIX fixture")
  test.setTimeout(90_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pl-lab-")))
  const project = join(dataDir, "protein-folding-benchmark")
  await promisify(execFile)("git", ["init", "-b", "feature/a-long-branch-name-for-footer", project])
  const fixture = join(dataDir, "stand-in")
  await writeFile(
    fixture,
    `#!/bin/sh\nexec '${process.execPath}' '${join(here, "fixtures/directCodex.cjs")}' '${dataDir}' "$@"\n`,
  )
  await chmod(fixture, 0o755)
  const inHours = (hours: number) => Math.floor(Date.now() / 1000) + hours * 3600
  await writeFile(
    join(dataDir, "usage.json"),
    JSON.stringify({
      tokenUsage: {
        total: { inputTokens: 1, outputTokens: 1 },
        last: { totalTokens: 42_000 },
        modelContextWindow: 100_000,
      },
      rateLimits: {
        primary: { usedPercent: 22, windowDurationMins: 300, resetsAt: inHours(3) },
        secondary: { usedPercent: 35, windowDurationMins: 10_080, resetsAt: inHours(100) },
      },
    }),
  )
  await mkdir(join(dataDir, "claude"))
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
      CODEX_HOME: dataDir,
      CLAUDE_CONFIG_DIR: join(dataDir, "claude"),
    },
  })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    const { client } = connectServer(dataDir)
    await client.settings.updateAgents.mutate({ executableOverrides: { codex: fixture } })
    await page.getByTestId("project-item").click()
    await page.getByTestId("central-add-menu").click()
    await page.getByTestId("central-add-agent").click()
    const chooser = page.getByTestId("new-agent-dialog")
    await chooser.getByLabel("Codex").locator("..").click()
    await chooser.getByTestId("start-chat").check()
    await chooser.getByRole("button", { name: "Start agent" }).click()
    await expect(page.getByTestId("chat-view")).toBeVisible({ timeout: 20_000 })

    const footer = page.getByTestId("window-status-bar")
    const usage = footer.getByTestId("chat-usage")
    await expect(usage).toContainText("Context 42% used")
    await expect(usage).toHaveAttribute(
      "title",
      /^Context 42% used · session 78% left \(resets .+\) · weekly 65% left \(resets .+\)$/,
    )
    await expect(page.getByTestId("editor-status-bar")).toHaveCount(0)
    const resize = async (width: number) => {
      await app.evaluate(({ BrowserWindow }, width) => {
        BrowserWindow.getAllWindows()[0]?.setSize(width, 800)
      }, width)
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
    }
    for (const width of [900, 1000, 1100, 1101, 1200, 1201, 1280, 1440]) {
      await resize(width)
      const room = await usage.evaluate((element) => {
        const controls = element.closest("footer")?.lastElementChild?.firstElementChild
        const branch = document.querySelector('[data-testid="status-bar-branch"]')
        if (!controls || !branch) throw new Error("Missing footer items")
        const { left, right } = element.getBoundingClientRect()
        return {
          cut: element.scrollWidth > element.clientWidth,
          beforeControls: right <= controls.getBoundingClientRect().left,
          afterBranch: left >= branch.getBoundingClientRect().right,
        }
      })
      expect
        .soft(room, `${width}px`)
        .toEqual({ cut: false, beforeControls: true, afterBranch: true })
    }
    await page.screenshot({ path: test.info().outputPath("footer-usage-1440.png") })
    await resize(1280)
    await expect(usage.getByText("session 78% left")).toBeVisible()
    await resize(1680)
    await expect(usage.getByText("weekly 65% left")).toBeVisible()
    await expect(usage.getByText(/resets/).first()).toBeVisible()
    await page.screenshot({ path: test.info().outputPath("footer-usage-1680.png") })

    await footer.getByRole("button", { name: "Hide status bar" }).click()
    const bar = page.getByTestId("editor-status-bar")
    await expect(bar.getByTestId("chat-usage")).toContainText("Context 42% used")
    await expect(bar.getByTestId("chat-usage").getByText("weekly 65% left")).toBeVisible()
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
