import { execFile } from "node:child_process"
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { promisify } from "node:util"
import { pinOneShotStandIn } from "./fixtures/oneShotPin"
import { _electron as electron, expect, type Page, test } from "./fixtures/playwright"
import { connectServer } from "./fixtures/serverClient"

// After bun run build, run this on an idle machine:
// PI_LAB_SYNC_BENCH=1 node node_modules/@playwright/test/cli.js test tests/e2e/markdown-sync.spec.ts --repeat-each=3
// biome-ignore lint/suspicious/noUndeclaredEnvVars: This local measurement is never cached by Turbo.
test.skip(process.env.PI_LAB_SYNC_BENCH !== "1", "Opt-in Markdown sync benchmark")

test.use({ trace: "off" })
const desktop = resolve("apps/desktop")
const git = promisify(execFile)
type Action = "status" | "drag" | "add" | "edit" | "external"
type Sample = { action: Action; diskMs: number; screenMs: number }

/** Real Git history exercises the same updated-time calculation as a user's TODO. */
async function project(root: string, index: number, total: number): Promise<string> {
  const path = join(root, `project-${index}`)
  await git("git", ["init", "-b", "main", path])
  const lines =
    index === 0
      ? [
          "# TODO",
          "",
          "## Queue",
          "- [ ] Move task",
          "- [ ] Status task",
          "- [ ] Edit task",
          "- [ ] Outside task",
          "## Moved",
          "- [ ] Keep here",
          "## Backlog",
        ]
      : [`# Project ${index}`]
  for (let i = index === 0 ? 5 : 0; i < total; i++)
    lines.push(`- [ ] Sample ${index}-${i} #priority/low #label/docs`)
  await writeFile(join(path, "TODO.md"), `${lines.join("\n")}\n`)
  await git("git", ["-C", path, "add", "TODO.md"])
  await git("git", [
    "-C",
    path,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "-m",
    "Initial tasks",
  ])
  return path
}

/** Time one submission against independent file and renderer observations. */
async function measure(
  page: Page,
  path: string,
  action: Action,
  selector: string,
  expected: RegExp,
  submit: () => Promise<unknown>,
): Promise<Sample> {
  // Capture the actual input rather than timing Playwright's locator and auto-wait.
  // Both processes use wall time in milliseconds on the same host. The screen
  // mark is the first animation frame with the new rendered row, before paint.
  const probe = await page.evaluateHandle(
    ({ action, selector }) => {
      if (document.querySelector(selector)) throw Error(`Target already displayed: ${action}`)
      const marks = { start: 0, screen: 0 }
      function frame() {
        if (document.querySelector(selector)?.checkVisibility()) marks.screen = Date.now()
        else requestAnimationFrame(frame)
      }
      if (action === "external") requestAnimationFrame(frame)
      else
        window.addEventListener(
          action === "drag" ? "drop" : action === "status" ? "click" : "keydown",
          () => {
            marks.start = Date.now()
            requestAnimationFrame(frame)
          },
          { capture: true, once: true },
        )
      return marks
    },
    { action, selector },
  )
  expect(await readFile(path, "utf8")).not.toMatch(expected)
  const externalStart = Date.now()
  // Sample independently of the UI. A readable replacement is not an fsync guarantee.
  const disk = async () => {
    while (Date.now() - externalStart < 15000) {
      if (expected.test(await readFile(path, "utf8"))) return Date.now()
      await sleep(5)
    }
    throw Error(`No disk change for ${action}`)
  }
  const [, diskAt] = await Promise.all([submit(), disk()])
  await page.waitForFunction((m) => m.screen > 0, probe, { timeout: 15000 })
  const { start, screen } = await probe.jsonValue()
  const from = action === "external" ? externalStart : start
  expect(from).toBeGreaterThan(0)
  return { action, diskMs: diskAt - from, screenMs: screen - from }
}

/** Measure heading moves and adds on the board, then status and title edits in List. */
async function benchmark(page: Page, path: string, total: number): Promise<Sample[]> {
  const samples: Sample[] = []
  await page.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await page.getByTestId("tasks-project-select").click()
  await page.getByRole("option", { name: "All projects", exact: true }).click()
  const cards = page.getByTestId("task-card")
  await expect(cards).toHaveCount(total, { timeout: 30_000 })
  const moved = page.getByRole("group", { name: "TODO / Moved", exact: true })
  samples.push(
    await measure(
      page,
      path,
      "drag",
      'fieldset[aria-label="TODO / Moved"] [data-testid="task-card"][data-feature-label="Move task"]',
      /^## Moved\n(?:[^#\n].*\n|\n)*- \[ \] Move task/m,
      () =>
        cards.filter({ hasText: "Move task" }).dragTo(moved, { targetPosition: { x: 16, y: 16 } }),
    ),
  )
  await moved.getByTestId("task-add").click()
  const input = moved.getByRole("textbox", { name: "New task title" })
  await input.fill("Added task")
  samples.push(
    await measure(
      page,
      path,
      "add",
      '[data-testid="task-card"][data-feature-label="Added task"]',
      /^- \[ \] Added task/m,
      () => input.press("Enter"),
    ),
  )
  await page.getByRole("button", { name: "List view" }).click()
  await page.getByRole("button", { name: "Display" }).click()
  await page.getByRole("button", { name: "Show done" }).click()
  await page.keyboard.press("Escape")
  const rows = page.getByTestId("task-row")
  samples.push(
    await measure(
      page,
      path,
      "status",
      '[data-testid="task-row"][data-done="true"] [data-feature-label="Status task"]',
      /^- \[x\] Status task/m,
      () =>
        rows.filter({ hasText: "Status task" }).getByRole("button", { name: "Mark done" }).click(),
    ),
  )
  // Sample different phases of the 5 s refetch cycle. Run before opening the
  // TODO panel, whose spec check may itself cause an extra refresh.
  await sleep(500 + 1500 * (test.info().repeatEachIndex % 3))
  const before = await readFile(path, "utf8")
  await writeFile(`${path}.new`, before.replace("Outside task", "Changed externally"))
  samples.push(
    await measure(
      page,
      path,
      "external",
      '[data-testid="task-row"] [data-feature-label="Changed externally"]',
      /^- \[ \] Changed externally/m,
      () => rename(`${path}.new`, path),
    ),
  )
  await rows.filter({ hasText: "Edit task" }).click()
  const title = page.getByTestId("todo-view").getByLabel("Title")
  await title.fill("Edited task")
  samples.push(
    await measure(
      page,
      path,
      "edit",
      '[data-testid="task-row"] [data-feature-label="Edited task"]',
      /^- \[ \] Edited task/m,
      () => title.press("Enter"),
    ),
  )
  return samples
}

for (const [projects, tasks] of [
  [1, 25],
  [1, 1000],
  [20, 50],
] as const) {
  test(`Markdown sync with ${projects} × ${tasks} tasks`, async () => {
    test.setTimeout(120_000)
    const dataDir = await mkdtemp(join(tmpdir(), "pi-lab-sync-"))
    const repo = await project(dataDir, 0, tasks)
    const app = await electron.launch({
      executablePath: createRequire(join(desktop, "package.json"))("electron"),
      args: [join(desktop, "out/main/index.js")],
      env: {
        ...process.env,
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        PI_LAB_DATA_DIR: dataDir,
        PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
        PI_LAB_TEST_OPEN_PROJECT: repo,
      },
    })
    try {
      const page = await app.firstWindow()
      await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
      await pinOneShotStandIn(dataDir)
      const server = connectServer(dataDir)
      try {
        for (let i = 1; i < projects; i++)
          await server.client.projects.open.mutate({ path: await project(dataDir, i, tasks) })
      } finally {
        server.close()
      }
      const samples = await benchmark(page, join(repo, "TODO.md"), tasks * projects)
      expect(samples.map((s) => s.action)).toEqual(["drag", "add", "status", "external", "edit"])
      for (const s of samples) {
        expect(s.diskMs).toBeGreaterThanOrEqual(0)
        expect(s.screenMs).toBeGreaterThanOrEqual(0)
      }
      console.log(
        "markdown-sync",
        JSON.stringify({ projects, tasks, run: test.info().repeatEachIndex + 1, samples }),
      )
    } finally {
      await app.close()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
}
