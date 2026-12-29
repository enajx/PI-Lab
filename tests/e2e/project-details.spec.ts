import { execFile } from "node:child_process"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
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

const desktop = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps", "desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string
// biome-ignore lint/suspicious/noUndeclaredEnvVars: Optional real packaged app verification.
const packagedBinary = process.env.PI_LAB_PACKAGED_BINARY

test("folder add and right-click Edit preserve project details and opens the selected project's Analysis", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-lab-details-"))
  const folder = join(dataDir, "repo")
  const other = join(dataDir, "other")
  let app: ElectronApplication | undefined
  try {
    await mkdir(folder)
    await mkdir(other)
    await writeFile(join(dataDir, "private-project.md"), "# Private project notes\n")
    await symlink(join(dataDir, "private-project.md"), join(folder, "PROJECT.md"))
    app = await electron.launch({
      executablePath: packagedBinary ?? electronPath,
      args: packagedBinary ? [] : [join(desktop, "out/main/index.js")],
      env: {
        ...process.env,
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        PI_LAB_DATA_DIR: dataDir,
        PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      },
    })
    const window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, folder)
    const startAdd = async () => {
      await window.getByTestId("dashboard-add-project").click()
      await window.getByTestId("add-project-folder").click()
      await expect(window.getByTestId("add-project-dialog")).toHaveCount(0)
    }
    await startAdd()
    await expect(window.getByTestId("project-card")).toHaveCount(1)
    await expect(window.getByTestId("project-setup-wizard")).toHaveCount(0)
    let card = window.getByTestId("project-card").filter({ hasText: "repo" })
    await expect(card.getByTestId("project-card-fetch-experiments")).toHaveCount(0)
    await expect(card.locator('[data-testid^="project-card-type-"]')).toHaveCount(0)
    await card
      .getByTestId("project-card-body")
      .click({ button: "right", position: { x: 24, y: 24 } })
    await window.getByTestId("project-card-menu-edit").click()
    await expect(window.getByTestId("edit-project-name")).toHaveValue("repo")
    await window.getByTestId("edit-project-deadline").fill("2027-03-12")
    await window.getByTestId("edit-project-tag-text").fill("Baseline")
    await window.getByTestId("edit-project-tag-add").click()
    await window.getByTestId("edit-project-emoji-choice").first().click()
    await expect(window.getByText("Tags", { exact: true })).toBeVisible()
    await expect(window.getByLabel("Tag color", { exact: true })).toHaveCount(0)
    await window
      .getByTestId("edit-project-dialog")
      .screenshot({ path: "/tmp/pi-lab-edit-project-tags.png" })
    await window.getByTestId("edit-project-name").fill("Project Renamed")
    await window.getByTestId("edit-project-type").selectOption("manuscript")
    await window.getByTestId("edit-project-deadline").fill("")
    await window.getByTestId("edit-project-save").click()
    await expect(window.getByTestId("edit-project-dialog")).toHaveCount(0)
    await window.reload()
    await expect(window.getByTestId("app-ready")).toBeVisible()
    card = window.getByTestId("project-card").filter({ hasText: "Project Renamed" })
    await expect(card).toContainText("Baseline")
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, other)
    await startAdd()
    await expect(window.getByTestId("project-card")).toHaveCount(2)
    await card.getByTestId("project-card-analysis").click()
    await expect(window.getByTestId("analysis-project-select")).toHaveText("Project Renamed")
  } finally {
    await app?.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

test("opening sibling folders adds each immediately without replacing existing projects", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-lab-folder-identity-"))
  const repo = join(dataDir, "example-repo")
  const names = ["paper-latex", "python-research", "cpp-research"]
  let app: ElectronApplication | undefined
  try {
    await promisify(execFile)("git", ["init", "-b", "main", repo])
    for (const name of names) await mkdir(join(repo, name))
    app = await electron.launch({
      executablePath: packagedBinary ?? electronPath,
      args: packagedBinary ? [] : [join(desktop, "out/main/index.js")],
      env: {
        ...process.env,
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        PI_LAB_DATA_DIR: dataDir,
        PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      },
    })
    const page = await app.firstWindow()
    await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    for (const [index, name] of names.entries()) {
      await app.evaluate(
        ({ dialog }, path) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
        },
        join(repo, name),
      )
      await page.getByTestId("dashboard-add-project").click()
      await page.getByTestId("add-project-folder").click()
      await expect(page.getByTestId("project-card")).toHaveCount(index + 1)
      await expect(page.getByTestId("add-project-dialog")).toHaveCount(0)
      for (const prior of names.slice(0, index + 1))
        await expect(page.getByTestId("project-card").filter({ hasText: prior })).toBeVisible()
    }
    await page.getByTestId("project-card").filter({ hasText: "cpp-research" }).click()
    await expect(page.getByTestId("project-view-type")).toHaveCount(0)
    await expect(page.getByTestId("project-view-title").getByRole("heading")).toHaveAttribute(
      "title",
      /\/example-repo\/cpp-research$/,
    )
  } finally {
    await app?.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

test("project navigation badge supports icons, emoji, and the first letter", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-lab-project-badge-"))
  const folder = join(dataDir, "sample")
  let app: ElectronApplication | undefined
  try {
    await mkdir(folder)
    app = await electron.launch({
      executablePath: packagedBinary ?? electronPath,
      args: packagedBinary ? [] : [join(desktop, "out/main/index.js")],
      env: {
        ...process.env,
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        PI_LAB_DATA_DIR: dataDir,
        PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
        PI_LAB_TEST_OPEN_PROJECT: folder,
      },
    })
    const page = await app.firstWindow()
    await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    const edit = async () => {
      await page
        .getByTestId("project-card-body")
        .click({ button: "right", position: { x: 24, y: 24 } })
      await page.getByTestId("project-card-menu-edit").click()
    }
    const save = async () => {
      await page.getByTestId("edit-project-save").click()
      await expect(page.getByTestId("edit-project-dialog")).toHaveCount(0)
    }
    const badge = page.getByTestId("project-navigation-badge")
    const kind = page.getByRole("combobox", { name: "Navigation badge", exact: true })
    await edit()
    await expect(kind).toBeVisible()
    await kind.selectOption("icon")
    await page.getByRole("combobox", { name: "Project icon", exact: true }).selectOption("flask")
    await save()
    await expect(badge.locator("svg.lucide-flask-conical.text-brand")).toBeVisible()
    await page.getByRole("button", { name: "Collapse sidebar" }).click()
    await expect(badge.locator("svg.lucide-flask-conical.text-brand")).toBeVisible()
    await page.getByRole("button", { name: "Expand sidebar" }).click()

    await edit()
    await kind.selectOption("emoji")
    await page.getByRole("combobox", { name: "Project emoji", exact: true }).selectOption("🧬")
    await page.getByRole("checkbox", { name: "Monochrome", exact: true }).check()
    await save()
    await page.reload()
    await expect(badge).toHaveText("🧬")
    await expect(badge.getByText("🧬")).toHaveCSS("filter", "grayscale(1)")
    await page.getByRole("button", { name: "Collapse sidebar" }).click()
    await expect(badge).toHaveText("🧬")
    await page.getByRole("button", { name: "Expand sidebar" }).click()

    await edit()
    await kind.selectOption("letter")
    await save()
    await expect(badge).toHaveText("s")
  } finally {
    await app?.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
