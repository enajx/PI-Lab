import { once } from "node:events"
import { existsSync } from "node:fs"
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { basename, join, resolve } from "node:path"
import type { ProjectZoteroFile } from "../../apps/desktop/src/shared/projectZotero"
import { startAgent, test } from "./fixtures/chatProfile"
import { onePagePdf } from "./fixtures/pdf"
import { expect } from "./fixtures/playwright"

/** A loopback stand-in for the Zotero local API. The attachments are real local PDFs. */
function zoteroApi(attachment: () => string) {
  const collection = {
    key: "ABCDEF23",
    data: { name: "Field studies" },
    meta: { numItems: 1, numCollections: 0 },
  }
  return createServer((request, response) => {
    const path = request.url?.split("?")[0]
    const routes: Record<string, unknown> = {
      "/api/users/0/items": [],
      "/api/users/0/collections/top": [collection],
      "/api/users/0/collections/ABCDEF23": collection,
      "/api/users/0/collections/ABCDEF23/items": [
        {
          key: "PAPER234",
          data: {
            itemType: "journalArticle",
            title: "Coastal survey",
            collections: [collection.key],
            creators: [{ name: "Avery Moss" }],
            date: "2024",
          },
        },
        {
          key: "FILE2345",
          data: {
            itemType: "attachment",
            parentItem: "PAPER234",
            linkMode: "linked_file",
            path: attachment(),
            filename: basename(attachment()),
            contentType: "application/pdf",
          },
        },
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
  const api = zoteroApi(() => current)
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
    await expect(edit.getByTestId("project-zotero")).toContainText("Local attachments 1")
    await edit.getByTestId("project-zotero").scrollIntoViewIfNeeded()
    await capture("Edit project")
    await edit.getByTestId("edit-project-save").click()
    await expect(edit).toBeHidden()
    await page.getByTestId("project-item").click()
    const summary = page.getByTestId("panel-summary").getByTestId("project-zotero")
    await expect(summary).toContainText("Local attachments 1")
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
    await summary.getByTestId("project-zotero-disconnect").click()
    await expect(summary.getByTestId("project-zotero-refresh")).toHaveCount(0)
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
