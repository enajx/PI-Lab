import { execFile } from "node:child_process"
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
import { connectServer } from "./fixtures/serverClient"

const execFileAsync = promisify(execFile)
const here = dirname(fileURLToPath(import.meta.url))
const desktop = join(here, "..", "..", "apps", "desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string
/** Hidden Electron, real Git and PTYs, with a Claude stand-in recording each launch. */
test("Agent start pickers carry project choices across + Agent, Cmd+T and Tasks", async () => {
  test.skip(process.platform === "win32", "Stand-in agent and daemon cleanup are POSIX")
  test.setTimeout(240_000)
  const rootDir = await realpath(await mkdtemp(join(tmpdir(), "pl-start-")))
  // Packaged Alpha archives the profile on first launch. Keep test inputs beside it.
  const dataDir = join(rootDir, "data")
  await mkdir(dataDir)
  const repoDir = join(rootDir, "repo")
  const standIn = join(rootDir, "stand-in")
  const todo = join(repoDir, "TODO.md")
  let app: ElectronApplication | null = null
  try {
    await execFileAsync("git", ["init", "-b", "main", repoDir])
    // The synthetic project must not run the developer's global checkout hooks.
    await execFileAsync("git", ["-C", repoDir, "config", "core.hooksPath", "/dev/null"])
    await writeFile(join(repoDir, "notes.md"), "# Notes\n")
    await writeFile(
      todo,
      ["# TODO", "", "## Implementation", "", "- [ ] Plot the loss curves #rq/RQ1", ""].join("\n"),
    )
    await writeFile(
      join(repoDir, "RESEARCH.md"),
      "# Research\n\n### RQ1 · Warmup\n\nDoes a longer warmup help small models?\n",
    )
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
    await execFileAsync("git", ["-C", repoDir, "switch", "-c", "topic"])
    await execFileAsync("git", [
      "-C",
      repoDir,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.org",
      "commit",
      "--allow-empty",
      "-m",
      "topic base",
    ])
    await execFileAsync("git", ["-C", repoDir, "switch", "main"])
    const record = join(rootDir, "launches")
    const modelCatalog = join(rootDir, "catalog.cjs")
    await writeFile(
      modelCatalog,
      `const { createInterface } = require("node:readline")
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line)
  if (request.request?.subtype === "initialize") {
    console.log(JSON.stringify({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: request.request_id,
        response: { models: [{ value: "fixture-model", displayName: "Fixture Model" }] },
      },
    }))
  }
})
`,
    )
    await writeFile(
      standIn,
      `#!/bin/sh
case "$*" in
  *--output-format*stream-json*) exec node '${modelCatalog}';;
esac
printf '%s|%s|%s|%s\\n' "$(pwd -P)" "$(git branch --show-current)" "$(git log -1 --format=%s)" "$*" >> '${record}'
exec cat
`,
    )
    await writeFile(record, "")
    await chmod(standIn, 0o755)

    // biome-ignore lint/suspicious/noUndeclaredEnvVars: Optional packaged app verification.
    const packagedBinary = process.env.PI_LAB_PACKAGED_BINARY
    app = await electron.launch({
      executablePath: packagedBinary ?? electronPath,
      args: packagedBinary ? [] : [join(desktop, "out", "main", "index.js")],
      env: {
        ...process.env,
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        PI_LAB_DATA_DIR: dataDir,
        PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
        PI_LAB_TEST_OPEN_PROJECT: repoDir,
        CLAUDE_CONFIG_DIR: join(dataDir, "claude-config"),
      },
    })
    const window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    const pinned = connectServer(dataDir)
    await pinned.client.settings.updateAgents.mutate({
      executableOverrides: { "claude-code": standIn, omp: join(rootDir, "missing-omp") },
    })
    await pinned.client.settings.updateEditor.mutate({ structuredChat: true })
    pinned.close()

    await window.getByTestId("project-item").click()
    await window.getByTestId("central-add-menu").click()
    await expect(window.getByTestId("central-add-menu-options").getByRole("menuitem")).toHaveText([
      "Start agent",
      "New terminal",
      "New file",
    ])
    await window.getByTestId("central-add-agent").click()
    const dialog = window.getByTestId("new-agent-dialog")
    const marks = dialog.locator("label[data-available] img")
    await expect(marks).toHaveCount(6)
    await expect
      .poll(() =>
        marks.evaluateAll((icons: HTMLImageElement[]) =>
          icons.every((icon) => icon.naturalWidth > 0),
        ),
      )
      .toBe(true)
    const rows = await marks.evaluateAll((icons) =>
      icons.map((icon) => icon.getBoundingClientRect().top),
    )
    expect(new Set(rows).size).toBe(2)
    expect(rows.filter((y) => y === rows[0])).toHaveLength(3)
    await dialog.getByLabel("Oh My Pi").locator("..").click()
    const help = dialog.getByRole("dialog", { name: /Oh My Pi/ })
    await expect(help).toContainText(join(rootDir, "missing-omp"))
    await expect(help).toContainText("https://omp.sh/install")
    await window.keyboard.press("Escape")
    await expect(help).toBeHidden()
    await expect(dialog).toBeVisible()
    await dialog.getByLabel("Claude Code").locator("..").click()
    const model = window.getByTestId("start-model")
    const effort = window.getByTestId("start-effort")
    const permission = window.getByTestId("start-permission")
    const branch = window.getByTestId("start-branch")
    const worktree = window.getByTestId("start-worktree")
    await expect(dialog.getByTestId("start-remember")).toHaveCount(0)
    await expect(dialog.getByRole("radio", { name: "Chat" })).toBeChecked()
    await dialog.getByRole("radio", { name: "Terminal" }).check()
    await expect(dialog.getByTestId("start-main")).toBeChecked()
    await expect(permission).toHaveValue("auto")
    expect(
      (await dialog.getByLabel("Claude Code").locator("..").boundingBox())?.height,
    ).toBeLessThan(42)
    expect((await permission.boundingBox())?.width).toBeLessThan(250)
    await expect(model.getByRole("option", { name: "Fixture Model" })).toHaveCount(1)
    await model.selectOption({ label: "Fixture Model" })
    await effort.selectOption("high")
    await permission.selectOption("plan")
    await worktree.check()
    await branch.selectOption("topic")
    const remembered = async () => {
      await expect(model).toHaveValue("fixture-model")
      await expect(effort).toHaveValue("high")
      await expect(permission).toHaveValue("plan")
      await expect(branch).toHaveValue("topic")
      await expect(worktree).toBeChecked()
    }
    const launches = async () =>
      (await readFile(record, "utf8"))
        .trim()
        .split("\n")
        .filter((line) => line.includes("--model fixture-model"))
    const folders = new Set<string>()
    const checkLaunch = async (index: number, place: "main" | "worktree") => {
      await expect.poll(launches, { timeout: 20000 }).toHaveLength(index + 1)
      const launch = (await launches())[index]
      if (!launch) throw new Error("Missing launch")
      const [folder, head, base, args] = launch.split("|")
      if (!folder || !head) throw new Error("Missing checkout or branch")
      expect(folders.has(folder)).toBe(false)
      folders.add(folder)
      if (place === "worktree") {
        expect(folder).not.toBe(repoDir)
        expect(head).not.toBe("topic")
        const worktrees = await execFileAsync("git", [
          "-C",
          repoDir,
          "worktree",
          "list",
          "--porcelain",
        ])
        expect(worktrees.stdout).toContain(`worktree ${folder}\n`)
      } else {
        expect(folder).toBe(repoDir)
        expect(head).toBe("topic")
      }
      expect(base).toBe("topic base")
      expect(args).toContain("--effort high")
      expect(args).toContain("--permission-mode plan")
      expect(args).not.toContain("--dangerously-skip-permissions")
    }
    await dialog.getByRole("button", { name: "Start agent" }).click()
    await checkLaunch(0, "worktree")
    const settings = connectServer(dataDir)
    await settings.client.settings.updateEditor.mutate({ structuredChat: false })
    settings.close()
    await window.keyboard.press("ControlOrMeta+t")
    await expect(dialog).toBeVisible()
    await remembered()
    await dialog.getByRole("button", { name: "Start agent" }).click()
    await checkLaunch(1, "worktree")
    await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
    await expect(window.getByTestId("tasks-heading-board")).toBeVisible({ timeout: 30_000 })

    // Start the agent on the task from its card; its session shows in Tasks.
    const frame = window
      .locator('[data-testid^="task-card-frame-"]')
      .filter({ hasText: "Plot the loss curves" })
    await frame.hover()
    await frame.getByRole("button", { name: "Assign to agent" }).click()
    await window.getByLabel("Agent to start").selectOption({ label: "Claude Code" })
    await remembered()
    await window.getByRole("button", { name: "Start", exact: true }).click()
    await checkLaunch(2, "worktree")
    expect(
      (await execFileAsync("git", ["-C", repoDir, "branch", "--show-current"])).stdout.trim(),
    ).toBe("main")
    await window.getByTestId("project-item").click()
    await window.getByTestId("central-new-agent").click()
    await remembered()
    await window.getByTestId("start-main").check()
    await dialog.getByRole("button", { name: "Start agent" }).click()
    await checkLaunch(3, "main")
    // This project’s checkout and model must not be applied to another project.
    const second = join(rootDir, "second")
    await execFileAsync("git", ["init", "-b", "main", second])
    await execFileAsync("git", ["-C", second, "config", "core.hooksPath", "/dev/null"])
    await execFileAsync("git", [
      "-C",
      second,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.org",
      "commit",
      "--allow-empty",
      "-m",
      "second fixture",
    ])
    const server = connectServer(dataDir)
    await server.client.projects.open.mutate({ path: second })
    server.close()
    await window.reload()
    await window.getByTestId("project-item").filter({ hasText: "second" }).click({ timeout: 15000 })
    await window.getByTestId("central-new-agent").click()
    await dialog.getByLabel("Claude Code").locator("..").click()
    await expect(model).toHaveValue("")
    await expect(effort).toHaveValue("")
    await expect(dialog.getByTestId("start-main")).toBeChecked()
    await expect(branch).toHaveValue("")
    await expect(permission).toHaveValue("auto")
    await model.selectOption({ label: "Fixture Model" })
    await expect(permission).toHaveValue("plan")
    await expect(dialog.getByTestId("start-remember")).toHaveCount(0)
  } finally {
    await app?.close()
    await rm(rootDir, { recursive: true, force: true })
  }
})
