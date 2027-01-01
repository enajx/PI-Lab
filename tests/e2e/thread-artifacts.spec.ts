import { execFile } from "node:child_process"
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { promisify } from "node:util"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  test,
} from "./fixtures/playwright"
import { connectServer, installChatHooks } from "./fixtures/serverClient"

const exec = promisify(execFile)
const desktop = join(import.meta.dirname, "../../apps/desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string

function written(path: string, sidechain: boolean): string {
  const common = { timestamp: new Date().toISOString(), isSidechain: sidechain }
  return `${[
    {
      ...common,
      type: "assistant",
      uuid: "call",
      message: {
        content: [
          { type: "tool_use", name: "Write", id: "write-image", input: { file_path: path } },
        ],
      },
    },
    {
      ...common,
      type: "user",
      uuid: "result",
      message: {
        content: [{ type: "tool_result", tool_use_id: "write-image", content: "Saved" }],
      },
    },
    {
      ...common,
      type: "assistant",
      uuid: "reply",
      message: {
        content: [
          { type: "text", text: sidechain ? "Child figure is ready" : "Root figure is ready" },
        ],
      },
    },
  ]
    .map((row) => JSON.stringify(row))
    .join("\n")}\n`
}

test("a thread opens its own artifact alone and beside the responsible thread", async () => {
  test.skip(process.platform === "win32", "The provider fixture uses a POSIX shell")
  test.setTimeout(120_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pl-thread-artifacts-")))
  const repo = join(dataDir, "repo")
  const claude = join(dataDir, "claude")
  const standIn = join(dataDir, "agent")
  const fixture = join(import.meta.dirname, "fixtures/chatStandIn.cjs")
  let app: ElectronApplication | undefined
  try {
    await exec("git", ["init", "-b", "main", repo])
    await exec("git", [
      "-C",
      repo,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@pi-lab.local",
      "commit",
      "--allow-empty",
      "-m",
      "fixture",
    ])
    await writeFile(standIn, `#!/bin/sh\nexec '${process.execPath}' '${fixture}' claude "$@"\n`)
    await chmod(standIn, 0o755)
    app = await electron.launch({
      executablePath: electronPath,
      args: [join(desktop, "out/main/index.js")],
      env: {
        ...process.env,
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        PI_LAB_DATA_DIR: dataDir,
        PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
        PI_LAB_TEST_OPEN_PROJECT: repo,
        CLAUDE_CONFIG_DIR: claude,
      },
    })
    const main = await app.firstWindow()
    await expect(main.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    const connection = connectServer(dataDir)
    await installChatHooks(connection.client, dataDir, "claude-code")
    await connection.client.settings.updateAgents.mutate({
      executableOverrides: { "claude-code": standIn },
    })
    connection.close()
    await main.getByTestId("project-item").click()
    await main.getByTestId("central-add-menu").click()
    await main.getByTestId("central-add-agent").click()
    const chooser = main.getByTestId("new-agent-dialog")
    await chooser.getByLabel("Claude Code").locator("..").click()
    await chooser.getByRole("button", { name: "Start agent" }).click()
    await expect(main.locator('[data-testid="terminal"]:visible')).toBeVisible()
    // The launch hook records the transcript path before the stand-in draws its banner.
    // Terminal resizes can clear that banner while the Claude session stays active.
    const hooks = join(dataDir, "agent-hooks")
    const [launch] = await readdir(hooks)
    const transcriptPointer = join(hooks, launch, "transcript")
    const readTranscriptPath = () =>
      readFile(transcriptPointer, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return ""
        throw error
      })
    await expect.poll(readTranscriptPath).toContain(join(claude, "projects"))
    const transcript = await readTranscriptPath()
    const childDir = join(dirname(transcript), basename(transcript, ".jsonl"), "subagents")
    await mkdir(childDir, { recursive: true })
    const rootPath = join(repo, "root.png")
    const childPath = join(repo, "child.png")
    const pixel = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    )
    await Promise.all([
      writeFile(rootPath, pixel),
      writeFile(childPath, pixel),
      appendFile(transcript, written(rootPath, false)),
      writeFile(
        join(childDir, "agent-child.meta.json"),
        JSON.stringify({
          spawnDepth: 1,
          description: "Figure worker",
          finished: true,
        }),
      ),
      writeFile(join(childDir, "agent-child.jsonl"), written(childPath, true)),
    ])

    await main.getByTestId("right-sidebar-pin").click()
    await main.getByTestId("pin-menu-tab-threads").click()
    await main.keyboard.press("Escape")
    await main.getByTestId("panel-tab-threads").click()
    const threads = main.getByTestId("panel-threads")
    await threads.getByRole("button", { name: /Figure worker/ }).click()
    const artifacts = threads.getByRole("region", { name: "Artefacts" })
    const openChild = artifacts.getByRole("button", { name: "child.png" })
    await expect(openChild.locator("img")).toHaveJSProperty("naturalWidth", 1, { timeout: 7_000 })
    await expect(artifacts.getByText("root.png")).toHaveCount(0)
    const alone = app.waitForEvent("window")
    await openChild.click()
    const preview = await alone
    await expect(preview.getByTestId("analysis-preview-image")).toHaveJSProperty("naturalWidth", 1)
    await expect(preview.getByRole("complementary", { name: "Artifact thread" })).toHaveCount(0)

    const withContext = app.waitForEvent("window")
    await artifacts.getByRole("button", { name: "Show artifact context" }).click()
    const context = await withContext
    await expect(context.getByTestId("analysis-preview-image")).toHaveJSProperty("naturalWidth", 1)
    const thread = context.getByRole("complementary", { name: "Artifact thread" })
    await expect(thread.getByText("Child figure is ready")).toBeVisible()
    await expect(thread.getByText("Root figure is ready")).toHaveCount(0)

    await threads.getByRole("button", { name: "All threads" }).click()
    await threads.getByRole("button", { name: /^Claude Code · / }).click()
    await expect(artifacts.getByRole("button", { name: "root.png" })).toBeVisible()
    await expect(artifacts.getByText("child.png")).toHaveCount(0)
  } finally {
    await app?.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
