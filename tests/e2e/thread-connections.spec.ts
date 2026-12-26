import { execFileSync } from "node:child_process"
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  test,
} from "./fixtures/playwright"
import { connectServer } from "./fixtures/serverClient"
import { stopServerIn } from "./fixtures/stopServer"

const desktop = join(dirname(fileURLToPath(import.meta.url)), "../../apps/desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string
const pullRequest = "https://github.com/example/repo/pull/54"
const featurePullRequest = "https://github.com/example/repo/pull/55"

/** Use the hidden desktop app, real Git and a local GitHub CLI stand-in. */
test("Project threads show distinct PRs for a feature branch in the main checkout and a worktree", async () => {
  test.skip(process.platform === "win32", "POSIX GitHub CLI fixture")
  test.setTimeout(60_000)
  const root = await realpath(await mkdtemp(join(tmpdir(), "pl-thread-connections-")))
  const dataDir = join(root, "data")
  const repo = join(root, "repo")
  const bin = join(root, "bin")
  let app: ElectronApplication | undefined
  try {
    await mkdir(bin)
    await mkdir(dataDir)
    execFileSync("git", ["init", "-b", "main", repo])
    await writeFile(join(repo, "TODO.md"), "# TODO\n\n- [ ] Run fixture analysis #id/fixture\n")
    execFileSync("git", ["-C", repo, "add", "TODO.md"])
    execFileSync("git", [
      "-C",
      repo,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.org",
      "commit",
      "-qm",
      "fixture",
    ])
    execFileSync("git", ["-C", repo, "branch", "feature/example"])
    const gh = join(bin, "gh")
    await writeFile(
      gh,
      `#!/bin/sh
[ "$1" = pr ] && [ "$2" = view ] || exit 1
case "$3" in
  fixture-worktree) echo '{"number":54,"url":"${pullRequest}"}' ;;
  feature/example) echo '{"number":55,"url":"${featurePullRequest}"}' ;;
  feature/next) echo '{"number":56,"url":"https://github.com/example/repo/pull/56"}' ;;
  *) exit 1 ;;
esac
`,
    )
    await chmod(gh, 0o755)
    app = await electron.launch({
      executablePath: electronPath,
      args: [join(desktop, "out", "main", "index.js")],
      env: {
        ...process.env,
        PATH: [bin, process.env.PATH ?? ""].join(delimiter),
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        PI_LAB_DATA_DIR: dataDir,
        PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
        PI_LAB_TEST_OPEN_PROJECT: repo,
      },
    })
    const page = await app.firstWindow()
    await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId("project-item")).toHaveCount(1)

    const server = connectServer(dataDir)
    const { worker, feature } = await (async () => {
      try {
        const [project] = await server.client.projects.list.query()
        if (!project) throw new Error("Fixture project unavailable")
        const worker = await server.client.sessions.start.mutate({
          projectId: project.id,
          agentId: "test-activity",
          origin: "project",
          workspaceMode: "worktree",
          name: "fixture-worktree",
          task: { relPath: "TODO.md", id: "fixture" },
        })
        const feature = await server.client.sessions.start.mutate({
          projectId: project.id,
          agentId: "test-activity",
          origin: "project",
          workspaceMode: "main",
          branch: "feature/example",
        })
        return { worker, feature }
      } finally {
        server.close()
      }
    })()
    await page.getByTestId("project-item").click()
    await page.getByTestId("right-sidebar-pin").click()
    await page.getByTestId("pin-menu-tab-threads").click()
    await page.keyboard.press("Escape")
    await page.getByTestId("panel-tab-threads").click()
    const panel = page.getByTestId("panel-threads")
    const pr = panel.getByTestId("thread-pull-request")
    await panel.getByRole("button", { name: new RegExp(feature.sessionId.slice(-6)) }).click()
    await expect(pr).toHaveText("GitHub #55")
    await expect(pr).toHaveAttribute("href", featurePullRequest)
    await panel.getByRole("button", { name: "All threads" }).click()
    execFileSync("git", ["-C", repo, "switch", "-q", "-c", "feature/next"])
    await panel.getByRole("button", { name: new RegExp(feature.sessionId.slice(-6)) }).click()
    await expect(pr).toHaveText("GitHub #56")
    await panel.getByRole("button", { name: "All threads" }).click()
    await panel.getByRole("button", { name: new RegExp(worker.sessionId.slice(-6)) }).click()
    await expect(pr).toHaveText("GitHub #54")
    await expect(pr).toHaveAttribute("href", pullRequest)
    await expect(pr.locator("svg")).toBeVisible()
    await panel.getByTestId("thread-task-link").click()
    await expect(page.getByTestId("tasks-heading-board")).toBeVisible()
    await expect(page.getByTestId("todo-view").getByLabel("Title")).toHaveValue(
      "Run fixture analysis",
    )
  } finally {
    await app?.close()
    await stopServerIn(dataDir)
    await rm(root, { recursive: true, force: true })
  }
})
