import { once } from "node:events"
import { existsSync } from "node:fs"
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { basename, join, resolve } from "node:path"
import { writeZoteroLibrary } from "../../apps/desktop/src/main/trpc/science/library/zoteroTestLibrary"
import type { ProjectZoteroFile } from "../../apps/desktop/src/shared/projectZotero"
import { startAgent, test } from "./fixtures/chatProfile"
import { onePagePdf } from "./fixtures/pdf"
import { expect } from "./fixtures/playwright"

/**
 * A loopback stand-in for the Zotero local API. The attachments are real local PDFs.
 * `others` are more collections; "Field studies" is inside the first of them.
 */
function zoteroApi(attachment: () => string, notes: string | null, others: object[]) {
  const collection = {
    key: "ABCDEF23",
    data: { name: "Field studies", parentCollection: others.length ? "PROJECTS" : false },
    meta: { numItems: notes ? 2 : 1, numCollections: 0 },
  }
  const paper = {
    key: "PAPER234",
    data: {
      itemType: "journalArticle",
      title: "Coastal survey",
      collections: [collection.key],
      creators: [{ name: "Avery Moss" }],
      date: "2024",
    },
  }
  return createServer((request, response) => {
    const path = request.url?.split("?")[0]
    const file = {
      key: "FILE2345",
      data: {
        itemType: "attachment",
        parentItem: "PAPER234",
        linkMode: "linked_file",
        path: attachment(),
        filename: basename(attachment()),
        contentType: "application/pdf",
      },
    }
    const routes: Record<string, unknown> = {
      "/api/users/0/items": [],
      "/api/users/0/items/top": [paper],
      "/api/users/0/items/PAPER234/children": [file],
      "/api/users/0/collections/top": [collection],
      "/api/users/0/collections": [...others, collection],
      "/api/users/0/collections/ABCDEF23": collection,
      "/api/users/0/collections/ABCDEF23/items": [
        paper,
        file,
        ...(notes
          ? [
              {
                key: "NOTE2345",
                data: {
                  itemType: "attachment",
                  linkMode: "linked_file",
                  collections: [collection.key],
                  path: notes,
                  title: "Field notes",
                  filename: basename(notes),
                  contentType: "text/markdown",
                },
              },
            ]
          : []),
      ],
    }
    response.writeHead(path && path in routes ? 200 : 404, { "Content-Type": "application/json" })
    response.end(JSON.stringify(routes[path ?? ""] ?? null))
  })
}

/** Read what the agent received, including any stray search terms or submission keys. */
async function typedKeys(dir: string): Promise<string> {
  const log = join(dir, "keys.log")
  if (!existsSync(log)) return ""
  return (
    (await readFile(log, "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((line) => (JSON.parse(line) as { data: string }).data)
      .join("")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: Ignore xterm focus and cursor position reports.
      .replace(/\u001b\[[IO]|\u001b\[\d+;\d+R/g, "")
  )
}

test("Project Zotero links existing files for Terminal and Chat and preserves originals on refresh and disconnect", async ({
  profile,
}, info) => {
  test.skip(process.platform === "win32", "The stand-in agents use POSIX executables")
  test.setTimeout(90_000)
  const dir = profile.dir
  const folder = join(dir, "sample", "zotero")
  const index = join(folder, "index.json")
  const original = join(dir, "survey report.pdf")
  const revised = join(dir, "revised report.pdf")
  await writeFile(original, onePagePdf("Survey"))
  await writeFile(revised, onePagePdf("Revised"))
  await mkdir(folder)
  await writeFile(join(folder, "notes.txt"), "Keep this")
  const messages = join(dir, "messages")
  // Use the structured Gemini stand-in in place of this profile's terminal Gemini.
  await writeFile(
    join(dir, "agy"),
    `#!/bin/sh
if [ "$1" != "acp" ]; then exit 0; fi
printf '%s' "$PI_LAB_ZOTERO_INDEX" > '${dir}/chat-index'
exec '${process.execPath}' '${resolve("tests/e2e/fixtures/structuredStandIn.cjs")}' '${messages}' '${dir}/continue' "$@"
`,
    { mode: 0o755 },
  )

  let current = original
  const api = zoteroApi(() => current, null, [])
  const variable = "PI_LAB_TEST_ZOTERO_LOCAL_API"
  const previous = process.env[variable]
  try {
    api.listen(0, "127.0.0.1")
    await once(api, "listening")
    const address = api.address()
    if (!address || typeof address === "string") throw new Error("No local Zotero test port")
    process.env[variable] = `http://127.0.0.1:${address.port}/api`
    const page = await profile.launch()
    const capture = async (name: string): Promise<void> => {
      await info.attach(name, {
        body: await page.screenshot({ path: info.outputPath(`${name}.png`) }),
        contentType: "image/png",
      })
    }
    await page
      .getByTestId("project-card-body")
      .click({ button: "right", position: { x: 24, y: 24 } })
    await page.getByTestId("project-card-menu-edit").click()
    const edit = page.getByTestId("edit-project-dialog")
    await expect(edit).toBeVisible()
    await expect(edit.getByTestId("project-zotero-connect")).toBeVisible()
    await edit.getByTestId("project-zotero-connect").click()
    const chooser = page.getByTestId("project-zotero-dialog")
    await chooser.getByTestId("zotero-use-local").click()
    await chooser.getByLabel("Field studies", { exact: true }).check()
    await capture("Collection selection")
    await chooser.getByTestId("project-zotero-save").click()
    await expect(chooser).toBeHidden()
    await expect(edit.getByTestId("project-zotero")).toHaveText("ZoteroManageRefreshField studies")
    await edit.getByTestId("project-zotero").scrollIntoViewIfNeeded()
    await capture("Edit project")
    await edit.getByTestId("edit-project-save").click()
    await expect(edit).toBeHidden()
    await page.getByTestId("project-item").click()
    const summary = page.getByTestId("panel-summary").getByTestId("project-zotero")
    await expect(summary.getByTestId("project-zotero-file")).toHaveCount(1)
    await expect(summary).not.toContainText("Local attachments")
    await summary.getByTestId("project-zotero-connect").click()
    await expect(chooser.getByLabel("Field studies", { exact: true })).toBeChecked()
    await page.keyboard.press("Escape")
    await expect(chooser).toBeHidden()

    const linkedPath = async (source: string): Promise<string> => {
      const files: ProjectZoteroFile[] = JSON.parse(await readFile(index, "utf8"))
      expect(files).toMatchObject([
        {
          title: "Coastal survey",
          authors: ["Avery Moss"],
          year: 2024,
          collection: "Field studies",
          filename: basename(source),
        },
      ])
      const path = files[0]?.path
      if (!path) throw new Error("Missing linked attachment")
      expect(path.startsWith(`${folder}/`)).toBe(true)
      expect((await lstat(path)).isSymbolicLink()).toBe(true)
      expect(await realpath(path)).toBe(source)
      return path
    }
    const link = await linkedPath(original)
    await startAgent(page, "Claude Code")
    const args = await readFile(join(dir, "argv.log"), "utf8")
    expect(args).toContain("--append-system-prompt")
    expect(args).toContain(index)
    const terminal = page.locator('[data-testid="terminal"]:visible')
    await terminal.locator(".xterm-helper-textarea").focus()
    await page.keyboard.type("Read @")
    const picker = page.getByTestId("zotero-picker")
    await expect(picker).toBeVisible()
    await page.keyboard.type("moss")
    await expect(picker.getByRole("option")).toContainText("Coastal survey")
    await capture("Terminal references")
    await page.keyboard.press("Enter")
    await expect(picker).toBeHidden()
    await expect.poll(() => typedKeys(dir)).toBe(`Read '${link}'`)

    await page.getByTestId("central-add-menu").click()
    await page.getByTestId("central-add-agent").click()
    const agent = page.getByTestId("new-agent-dialog")
    await agent.getByLabel("Gemini").locator("..").click()
    await agent.getByTestId("start-chat").check()
    await agent.getByRole("button", { name: "Start agent" }).click()
    const input = page.getByTestId("chat-view").getByTestId("chat-input")
    await expect(input).toBeEditable({ timeout: 20_000 })
    expect(await readFile(join(dir, "chat-index"), "utf8")).toBe(index)
    await input.pressSequentially("Read @coastal")
    await expect(picker.getByRole("option")).toContainText("Avery Moss")
    await capture("Chat references")
    await input.press("Enter")
    await expect(picker).toBeHidden()
    await expect(input).toHaveValue(`Read ${JSON.stringify(link)}`)
    await expect(page.getByTestId("chat-user")).toHaveCount(0)

    current = revised
    await summary.getByTestId("project-zotero-refresh").click()
    await input.fill("@revised")
    await expect(picker.getByRole("option")).toContainText(basename(revised))
    await input.press("Escape")
    const newLink = await linkedPath(revised)
    if (newLink !== link) expect(existsSync(link)).toBe(false)
    expect(await readFile(join(folder, "notes.txt"), "utf8")).toBe("Keep this")
    await summary.getByTestId("project-zotero-connect").click()
    await chooser.getByTestId("project-zotero-disconnect").click()
    await expect(chooser).toBeHidden()
    await expect(summary.getByTestId("project-zotero-refresh")).toHaveCount(0)
    await expect(summary.getByTestId("project-zotero-file")).toHaveCount(0)
    expect(existsSync(newLink)).toBe(false)
    expect(existsSync(index)).toBe(false)
    expect(await readFile(join(folder, "notes.txt"), "utf8")).toBe("Keep this")
    expect(await readFile(original, "utf8")).toBe(onePagePdf("Survey"))
    expect(await readFile(revised, "utf8")).toBe(onePagePdf("Revised"))
    expect(await typedKeys(dir)).toBe(`Read '${link}'`)
    expect(existsSync(messages)).toBe(false)
  } finally {
    if (previous === undefined) delete process.env[variable]
    else process.env[variable] = previous
    api.close()
  }
})

test("Zotero files open in the centre from Summary and the optional panel, or in Library", async ({
  profile,
}, info) => {
  const original = join(profile.dir, "survey report.pdf")
  await writeFile(original, onePagePdf("Survey"))
  const notes = join(profile.dir, "field.md")
  await writeFile(notes, "# Tidal observations")
  const api = zoteroApi(() => original, notes, [])
  const variable = "PI_LAB_TEST_ZOTERO_LOCAL_API"
  const previous = process.env[variable]
  try {
    api.listen(0, "127.0.0.1")
    await once(api, "listening")
    const address = api.address()
    if (!address || typeof address === "string") throw new Error("No local Zotero test port")
    process.env[variable] = `http://127.0.0.1:${address.port}/api`
    const page = await profile.launch()
    await page.getByTestId("project-item").click()
    const summary = page.getByTestId("panel-summary")
    await expect(page.getByTestId("panel-tab-zotero")).toHaveCount(0)
    await summary.getByTestId("project-zotero-connect").click()
    const chooser = page.getByTestId("project-zotero-dialog")
    await chooser.getByTestId("zotero-use-local").click()
    await chooser.getByLabel("Field studies", { exact: true }).check()
    await chooser.getByTestId("project-zotero-save").click()
    await expect(chooser).toBeHidden()
    const files = summary.getByTestId("project-zotero-file")
    await expect(files).toHaveCount(2)
    const file = files.filter({ hasText: "Coastal survey" })
    await expect(file).toContainText("Coastal survey")
    await expect(file).toContainText("Avery Moss")
    await expect(file).toContainText("2024")
    await expect(file).toContainText("survey report.pdf")
    await file.press("Shift+F10")
    await expect(page.getByRole("menuitem", { name: "Chat with agent" })).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await expect(page.getByRole("menuitem", { name: "Open in Library" })).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(file).toBeFocused()
    await file.click()
    const centre = page.getByTestId("central-panel")
    await expect(centre.locator("canvas").first()).toBeVisible()
    await page.screenshot({ path: info.outputPath("summary.png") })
    await page.getByTestId("right-sidebar-pin").click()
    await page.getByTestId("pin-menu-tab-zotero").click()
    await page.keyboard.press("Escape")
    await page.getByTestId("panel-tab-zotero").click()
    const panel = page.getByTestId("panel-zotero")
    await expect(panel).toContainText("Field studies")
    const rows = panel.getByTestId("project-zotero-file")
    const row = rows.filter({ hasText: "Coastal survey" })
    await row.click()
    await expect(centre.getByTestId("central-tab")).toHaveCount(1)
    await rows.filter({ hasText: "Field notes" }).click()
    await expect(centre.getByTestId("library-viewer-markdown")).toContainText("Tidal observations")
    await expect(centre.getByTestId("central-tab")).toHaveCount(2)
    await expect(centre.locator("canvas").first()).toBeHidden()
    await centre.getByTestId("central-tab").filter({ hasText: "survey report.pdf" }).click()
    await expect(centre.locator("canvas").first()).toBeVisible()
    await expect(centre.getByTestId("library-viewer-markdown")).toBeHidden()
    await row.click({ button: "right" })
    const open = page.getByRole("menuitem", { name: "Open in Library" })
    await expect(open).toBeVisible()
    await page.screenshot({ path: info.outputPath("panel.png") })
    await open.click()
    const library = page.getByTestId("science-library")
    await expect(library.getByTestId("library-viewer-tab")).toContainText("Coastal survey")
    await expect(library.getByTestId("library-viewer-pdf").locator("canvas").first()).toBeVisible()
    await page.screenshot({ path: info.outputPath("library.png") })
    expect(await readFile(original, "utf8")).toBe(onePagePdf("Survey"))
  } finally {
    if (previous === undefined) delete process.env[variable]
    else process.env[variable] = previous
    api.close()
  }
})

test("Choose a nested collection in the tree, then chat with an agent about its paper", async ({
  profile,
}, info) => {
  test.skip(process.platform === "win32", "The stand-in agents use POSIX executables")
  const original = join(profile.dir, "survey report.pdf")
  await writeFile(original, onePagePdf("Survey"))
  const others = [
    { key: "PROJECTS", data: { name: "Projects", parentCollection: false } },
    { key: "TIDES234", data: { name: "Tidal models", parentCollection: "PROJECTS" } },
    { key: "HARBOUR2", data: { name: "Harbour", parentCollection: "TIDES234" } },
    ...["Archive", "Books", "Grants", "Instruments", "Methods", "Reviews", "Teaching"].map(
      (name, index) => ({ key: `TOPLEVE${index}`, data: { name, parentCollection: false } }),
    ),
  ]
  const api = zoteroApi(() => original, null, others)
  const variable = "PI_LAB_TEST_ZOTERO_LOCAL_API"
  const previous = process.env[variable]
  try {
    api.listen(0, "127.0.0.1")
    await once(api, "listening")
    const address = api.address()
    if (!address || typeof address === "string") throw new Error("No local Zotero test port")
    process.env[variable] = `http://127.0.0.1:${address.port}/api`
    const page = await profile.launch()
    const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) })
    await page.getByTestId("project-item").click()
    const summary = page.getByTestId("panel-summary")
    await summary.getByTestId("project-zotero-connect").click()
    const chooser = page.getByTestId("project-zotero-dialog")
    await chooser.getByTestId("zotero-use-local").click()

    // The edges fade only where more rows are out of view.
    const list = chooser.locator(".scroll-fade")
    const fades = () =>
      list.evaluate((node) =>
        ["::before", "::after"].map((edge) => Number(getComputedStyle(node, edge).opacity)),
      )
    await expect(chooser.getByRole("checkbox")).toHaveCount(8)
    await expect.poll(fades).toEqual([0, 1])
    await shot("tree-start")
    await chooser.getByRole("button", { name: "Projects" }).click()
    await chooser.getByRole("button", { name: "Tidal models" }).click()
    await expect(chooser.getByRole("checkbox", { name: "Harbour" })).toBeVisible()
    await list.evaluate((node) => node.scrollTo(0, 60))
    await expect.poll(fades).toEqual([1, 1])
    await shot("tree-middle")
    await list.evaluate((node) => node.scrollTo(0, node.scrollHeight))
    await expect.poll(fades).toEqual([1, 0])
    await shot("tree-end")

    const search = chooser.getByLabel("Find a collection by name")
    await search.fill("field")
    await expect(chooser.getByRole("checkbox")).toHaveCount(2)
    await expect.poll(fades).toEqual([0, 0])
    await chooser.getByText("Field studies", { exact: true }).click()
    await expect(chooser.getByRole("checkbox", { name: "Field studies" })).toBeChecked()
    await expect(chooser.getByRole("checkbox", { name: "Projects" })).not.toBeChecked()
    await shot("tree-search")
    await chooser.getByTestId("project-zotero-save").click()
    await expect(chooser).toBeHidden()

    const file = summary.getByTestId("project-zotero-file")
    await expect(file).toHaveCount(1)
    await summary.getByTestId("project-zotero-connect").click()
    await expect(chooser.getByRole("button", { name: "Projects" })).toHaveAttribute(
      "aria-expanded",
      "true",
    )
    await expect(chooser.getByRole("checkbox", { name: "Field studies" })).toBeChecked()
    await shot("manage")
    await page.keyboard.press("Escape")

    await file.click({ button: "right" })
    await shot("project-menu")
    await page.getByRole("menuitem", { name: "Chat with agent" }).click()
    const tabs = page.getByTestId("central-panel").getByTestId("central-tab")
    await expect(tabs).toHaveCount(1)
    await expect(tabs).toContainText("Coastal survey")
    const sent = () => readFile(join(profile.dir, "argv.log"), "utf8").catch(() => "")
    await expect.poll(sent).toContain("Authors: Avery Moss\nYear: 2024\nFile: ")
    const link = /File: (.*)/.exec(await sent())?.[1] ?? ""
    expect(link.startsWith(join(profile.dir, "sample", "zotero"))).toBe(true)
    expect(await realpath(link)).toBe(original)
    await shot("project-chat")

    await page.locator('[data-testid="science-nav-item"][data-science-tab="library"]').click()
    await page.getByTestId("library-all-items").click()
    await page.getByTestId("library-item").click({ button: "right" })
    await shot("library-menu")
    await page.getByRole("menuitem", { name: "Chat with agent" }).click()
    await expect(tabs).toHaveCount(2)
    await expect.poll(sent).toContain(`File: ${original}\n`)
    await shot("library-chat")
  } finally {
    if (previous === undefined) delete process.env[variable]
    else process.env[variable] = previous
    api.close()
  }
})

test("local Zotero works with its API turned off, and still works when Zotero is closed", async ({
  profile,
}, info) => {
  const home = join(profile.dir, "zotero-home")
  const library = writeZoteroLibrary(join(home, "Zotero"))
  library.pragma("locking_mode = EXCLUSIVE")
  library.exec("UPDATE version SET version = version")
  await writeFile(
    join(home, "Zotero", "storage", "PDFSTOR2", "survey.pdf"),
    onePagePdf("Coastal survey"),
  )
  // Zotero is open, and its setting for other applications is off, as after a normal install.
  const zotero = createServer((request, response) => {
    const ping = request.url === "/connector/ping"
    response.writeHead(ping ? 200 : 403, { "Content-Type": "text/plain" })
    response.end(ping ? "Zotero is running" : "Local API is not enabled")
  })
  const names = ["PI_LAB_TEST_ZOTERO_LOCAL_API", "PI_LAB_TEST_ZOTERO_HOME"] as const
  const previous = names.map((name) => process.env[name])
  try {
    zotero.listen(0, "127.0.0.1")
    await once(zotero, "listening")
    const address = zotero.address()
    if (!address || typeof address === "string") throw new Error("No local Zotero test port")
    process.env.PI_LAB_TEST_ZOTERO_LOCAL_API = `http://127.0.0.1:${address.port}/api`
    process.env.PI_LAB_TEST_ZOTERO_HOME = home
    const page = await profile.launch()
    await page.locator('[data-testid="science-nav-item"][data-science-tab="library"]').click()
    const card = page.getByTestId("zotero-chooser-local")
    const label = card.getByTestId("zotero-local-detected")
    await expect(label).toHaveText("Ready to use")
    // Title and label each stay on one line in the narrow card.
    for (const text of [card.getByText("Zotero local", { exact: true }), label])
      expect((await text.boundingBox())?.height).toBeLessThan(26)
    await page.screenshot({ path: info.outputPath("library-ready.png") })

    await card.getByTestId("zotero-use-local").click()
    const list = page.getByTestId("science-library")
    await expect(list.getByText("Field studies")).toBeVisible()
    await page.screenshot({ path: info.outputPath("library-collections.png") })
    await list.getByText("Field studies").click()
    await list.getByText("Avery Moss, Tide Group").click()
    await expect(list.getByTestId("library-viewer-pdf").locator("canvas").first()).toBeVisible()
    await page.screenshot({ path: info.outputPath("library-paper.png") })

    zotero.close()
    zotero.closeAllConnections()
    await page.getByTestId("project-item").click()
    const summary = page.getByTestId("panel-summary")
    await summary.getByTestId("project-zotero-connect").click()
    const chooser = page.getByTestId("project-zotero-dialog")
    await chooser.getByRole("checkbox", { name: "Field studies" }).click()
    await page.screenshot({ path: info.outputPath("project-closed.png") })
    await chooser.getByTestId("project-zotero-save").click()
    await expect(summary.getByTestId("project-zotero-file")).toContainText("Coastal survey")
  } finally {
    for (const [index, name] of names.entries()) {
      const value = previous[index]
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    zotero.close()
    library.close()
  }
})
