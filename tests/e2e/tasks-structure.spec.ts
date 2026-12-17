import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer, type Server } from "node:http"
import { createRequire } from "node:module"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { pinOneShotStandIn } from "./fixtures/oneShotPin"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  test,
} from "./fixtures/playwright"

// Linked tasks and task resources in the real Electron build, with a synthetic
// repository and a stand-in Zotero local API (a synthetic library); the real
// Zotero is never read.

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string
const execFileAsync = promisify(execFile)

const TODO = [
  "# TODO",
  "",
  "## Work",
  "",
  "- [ ] Prepare data #id/prep1 #blocks/train1",
  "- [ ] Train model #id/train1 #related/eval1 #resource/https://example.org/notes",
  "- [x] Old step #id/old1 #blocks/eval1",
  "- [ ] Evaluate #id/eval1",
  "",
].join("\n")

/** A synthetic Zotero library: one collection and three papers. */
const PAPERS = [
  { key: "P1", title: "Attention is all you need", last: "Vaswani", date: "2017" },
  { key: "P2", title: "Deep residual learning", last: "He", date: "2016" },
  { key: "P3", title: "Vision transformers", last: "Dosovitskiy", date: "2020" },
]

function zoteroItem(paper: (typeof PAPERS)[number]) {
  return {
    key: paper.key,
    data: {
      title: paper.title,
      itemType: "journalArticle",
      date: paper.date,
      creators: [{ firstName: "A.", lastName: paper.last }],
    },
  }
}

/** Answers the Zotero local API paths PI Lab reads, and records the requests. */
function zoteroStandIn(requests: string[]): Server {
  return createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://stand-in")
    requests.push(url.pathname + url.search)
    const path = url.pathname.replace(/^\/api\/users\/0/, "")
    let body: unknown = []
    if (path === "/collections/top") {
      body = [
        { key: "C1", data: { name: "Transformers" }, meta: { numItems: 1, numCollections: 0 } },
      ]
    } else if (path === "/collections/C1/items/top") {
      body = PAPERS.filter((paper) => paper.key === "P3").map(zoteroItem)
    } else if (path === "/items/top") {
      const q = url.searchParams.get("q")?.toLowerCase()
      body = PAPERS.filter((paper) => !q || paper.title.toLowerCase().includes(q)).map(zoteroItem)
    }
    response.writeHead(200, { "Content-Type": "application/json" })
    response.end(JSON.stringify(body))
  })
}

let app: ElectronApplication
let dataDir: string
let repoDir: string
let zotero: Server
const zoteroRequests: string[] = []

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-tasks-structure-"))
  repoDir = join(dataDir, "repo")
  await mkdir(repoDir)
  await execFileAsync("git", ["init", "-b", "main", repoDir])
  const git = (args: string[]) => execFileAsync("git", ["-C", repoDir, ...args])
  await git(["config", "user.email", "test@pi-lab.local"])
  await git(["config", "user.name", "PI Lab Test"])
  await writeFile(join(repoDir, "TODO.md"), TODO)
  await git(["add", "."])
  await git(["commit", "-m", "initial"])
  zoteroRequests.length = 0
  zotero = zoteroStandIn(zoteroRequests)
  await new Promise<void>((done) => zotero.listen(0, "127.0.0.1", done))
  const port = (zotero.address() as AddressInfo).port
  app = await electron.launch({
    executablePath: ELECTRON_PATH,
    args: [MAIN_ENTRY],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: repoDir,
      PI_LAB_TEST_ZOTERO_LOCAL_API: `http://127.0.0.1:${port}/api`,
    },
  })
  // Opening a TODO view runs the spec check: a stand-in, never the real agent.
  await expect((await app.firstWindow()).getByTestId("app-ready")).toBeVisible({
    timeout: 30_000,
  })
  await pinOneShotStandIn(dataDir)
})

test.afterEach(async () => {
  await app?.close()
  await new Promise((done) => zotero?.close(done))
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

const todo = () => readFile(join(repoDir, "TODO.md"), "utf8")

test("linked tasks show their titles and a Blocked mark; resources are added as a list, from the library, or as tags", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })

  // Connect the stand-in Zotero library from the Library tab.
  await window.locator('[data-testid="science-nav-item"][data-science-tab="library"]').click()
  await window.getByTestId("zotero-use-local").click()
  await expect(window.getByTestId("library-source-chooser")).toHaveCount(0, { timeout: 30_000 })

  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(window.getByTestId("tasks-heading-board")).toBeVisible({ timeout: 30_000 })
  const card = (title: string) => window.getByTestId("task-card").filter({ hasText: title })

  // Blocked: an open task blocks it ("Prepare data" has #blocks/train1); a done blocker does not count.
  await expect(card("Train model").getByTestId("task-blocked-badge")).toHaveText("Blocked")
  await expect(card("Evaluate").getByTestId("task-blocked-badge")).toHaveCount(0)
  await expect(card("Prepare data").getByTestId("task-blocked-badge")).toHaveCount(0)
  await window.screenshot({ path: resolve(".cache", "screens", "tasks-structure-board.png") })

  // The TODO view lists the links with titles, in both directions, and the tag resource.
  await card("Train model").click()
  const view = window.getByTestId("todo-view")
  const links = view.getByRole("region", { name: "Linked tasks" })
  await expect(links.getByTestId("todo-links-blocked-by")).toContainText("Prepare data")
  await expect(links.getByTestId("todo-links-related")).toContainText("Evaluate")
  await expect(view.getByTestId("todo-resource")).toHaveText(["https://example.org/notes"])

  // A path typed in goes to the task's Resources: list (the default style).
  await view.getByRole("button", { name: "Add document or link" }).click()
  await window.getByLabel("Link or path").fill("../shared/data.csv")
  await window.getByRole("button", { name: "Add", exact: true }).click()
  await expect.poll(todo).toContain("  Resources:\n  - [../shared/data.csv](../shared/data.csv)")

  // @ searches the library tree; the chosen Zotero item is linked by its zotero:// address.
  await view.getByRole("button", { name: "Add document or link" }).click()
  await window.getByLabel("Link or path").fill("@")
  const picker = window.getByTestId("library-picker")
  await expect(picker.getByRole("button", { name: /Transformers/ })).toBeVisible()
  await window.getByLabel("Link or path").fill("@zotero attn")
  await expect(picker.getByRole("button", { name: /Deep residual learning/ })).toHaveCount(0)
  await window.screenshot({ path: resolve(".cache", "screens", "tasks-structure-picker.png") })
  await picker.getByRole("button", { name: /Attention is all you need/ }).click()
  await expect
    .poll(todo)
    .toContain("  - [Attention is all you need](zotero://select/library/items/P1)")
  expect(zoteroRequests.some((request) => request.includes("q=attn"))).toBe(true)
  await expect(view.getByTestId("todo-resource")).toHaveCount(3)
  await window.screenshot({ path: resolve(".cache", "screens", "tasks-structure-view.png") })

  // Clicking a linked task opens it in the view.
  await links.getByRole("button", { name: "Prepare data" }).click()
  await expect(view.getByLabel("Title")).toHaveValue("Prepare data")
  await view.getByRole("button", { name: "Close task" }).click()

  // Settings > Tasks: resources as #resource/ tags.
  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-tasks").click()
  await window.getByTestId("settings-task-resource-style").selectOption("tag")
  await window.getByTestId("settings-back").click()
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await card("Prepare data").click()
  await view.getByRole("button", { name: "Add document or link" }).click()
  await window.getByLabel("Link or path").fill("/data/shared/raw data.csv")
  await window.getByRole("button", { name: "Add", exact: true }).click()

  await expect
    .poll(todo)
    .toBe(
      [
        "# TODO",
        "",
        "## Work",
        "",
        "- [ ] Prepare data #id/prep1 #status/planned #blocks/train1 #resource//data/shared/raw%20data.csv",
        "- [ ] Train model #id/train1 #status/planned #related/eval1 #resource/https://example.org/notes",
        "  Resources:",
        "  - [../shared/data.csv](../shared/data.csv)",
        "  - [Attention is all you need](zotero://select/library/items/P1)",
        "- [x] Old step #id/old1 #blocks/eval1",
        "- [ ] Evaluate #id/eval1",
        "",
      ].join("\n"),
    )
})
