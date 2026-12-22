import { statSync } from "node:fs"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"
import {
  Database,
  type Profile,
  previousInstall,
  saved,
  startAgent,
  test,
  turn,
} from "./fixtures/chatProfile"
import { expect, type Page } from "./fixtures/playwright"
import { connectServer } from "./fixtures/serverClient"

test.skip(process.platform === "win32", "POSIX stand-in")
test.beforeEach(() => test.setTimeout(120_000))

const day = 86_400_000

/** Count the same live files a user can inspect in the data folder. */
function diskSize(profile: Profile): number {
  return ["", "-wal", "-shm"].reduce(
    (sum, suffix) => sum + (statSync(profile.chats + suffix, { throwIfNoEntry: false })?.size ?? 0),
    0,
  )
}

async function settings(page: Page): Promise<void> {
  await page.getByTestId("nav-settings").click()
  await page.getByTestId("settings-nav-agents").click()
  await expect(page.getByTestId("settings-chat-storage")).toBeVisible()
}

function titles(profile: Profile): string[] {
  const db = new Database(profile.chats, { readonly: true })
  const rows = db.prepare("SELECT title FROM chats ORDER BY title").pluck().all()
  db.close()
  return rows
}

/** Seed exact stored sizes with gzip tool results. Zero padding is valid after a gzip member. */
function addChat(profile: Profile, title: string, days: number, size: number): void {
  const db = new Database(profile.chats)
  db.function("chat_search_text", { varargs: true }, () => "")
  const at = Date.now() - days * day
  const result = Buffer.alloc(Math.min(1_000_000, size))
  gzipSync("Synthetic readings").copy(result)
  const insert = db.prepare(`INSERT INTO chat_items
    (chat_id,id,position,kind,at,tool_name,tool_result,size)
    VALUES (?,?,?,'tool-call',?,'Read',?,?)`)
  db.transaction(() => {
    db.prepare(`INSERT INTO chats
      (id,agent_id,conversation_id,project_path,source,title,created_at,last_activity,saved_size)
      VALUES (?,'codex',?,?,'pi-lab',?,?,?,?)`).run(
      title,
      title,
      join(profile.dir, "sample"),
      title,
      at,
      at,
      size,
    )
    if (size === 1) {
      db.prepare(
        "INSERT INTO chat_items(chat_id,id,position,kind,at,text,size) VALUES(?,'a',0,'thinking',?,'1',1)",
      ).run(title, at)
      return
    }
    for (let i = 0; i * result.length < size; i++) {
      const bytes = result.subarray(0, size - i * result.length)
      insert.run(title, String(i), i, at, bytes, bytes.length)
    }
  })()
  db.close()
}

/** Send the stand-in's 84,000 byte tool output through the real terminal and hooks. */
async function readNotes(profile: Profile, sessionId: string): Promise<void> {
  const link = connectServer(profile.dir)
  try {
    await link.client.terminal.write.mutate({ sessionId, data: "hello" })
    await new Promise((resolve) => setTimeout(resolve, 600))
    await link.client.terminal.write.mutate({ sessionId, data: "\r" })
  } finally {
    link.close()
  }
}

function outputs(profile: Profile): number[] {
  const db = new Database(profile.chats, { readonly: true })
  const rows = db
    .prepare("SELECT tool_result FROM chat_items WHERE tool_result IS NOT NULL ORDER BY rowid")
    .pluck()
    .all()
  db.close()
  return rows.map((result: Buffer) => gunzipSync(result).length)
}

test("Only new chats use the optional 64 KiB limit, even after a restart", async ({ profile }) => {
  const page = await profile.launch()
  await page.getByTestId("project-item").click()
  const first = await startAgent(page, "Claude Code")
  await readNotes(profile, first)
  await expect.poll(() => outputs(profile)).toEqual([84_000])
  await settings(page)
  const limit = page.getByTestId("settings-limit-chat-output")
  await expect(limit).toHaveAttribute("aria-checked", "false")
  await limit.click()
  await expect(limit).toHaveAttribute("aria-checked", "true")
  await page.getByTestId("settings-back").click()
  const next = await startAgent(page, "Codex", first)
  await readNotes(profile, next)
  await expect.poll(() => outputs(profile)).toEqual([84_000, 65_536])
  await profile.stop()
  const reopened = await profile.launch()
  await settings(reopened)
  await expect(reopened.getByTestId("settings-limit-chat-output")).toHaveAttribute(
    "aria-checked",
    "true",
  )
  expect(outputs(profile)).toEqual([84_000, 65_536])
})

test("Clean up returns disk space, keeps running chats, and respects the selected period", async ({
  profile,
}, info) => {
  const page = await profile.launch()
  await page.getByTestId("project-item").click()
  const id = await startAgent(page, "Claude Code")
  await turn(profile, page, id, "running")
  await expect.poll(() => saved(profile)).toEqual(["running"])
  const db = new Database(profile.chats)
  db.prepare("UPDATE chats SET last_activity=1 WHERE title='running'").run()
  db.close()
  addChat(profile, "Last week", 3, 1_000)
  addChat(profile, "Last month", 42, 1_000_000)
  addChat(profile, "Last year", 370, 8_000_000)
  await settings(page)
  const cleanup = page.getByTestId("settings-chat-cleanup")
  const period = page.getByTestId("settings-chat-period")
  const size = page.getByTestId("settings-chat-size")
  await expect(period).toHaveValue("month")
  await period.selectOption("quarter")
  await expect(period).toHaveValue("quarter")
  await expect(cleanup).toBeEnabled()
  const before = diskSize(profile)
  await expect(size).toHaveAttribute("title", new RegExp(String(before)))
  await page
    .getByTestId("settings-chat-copy")
    .screenshot({ path: info.outputPath("chat-storage.png") })
  await cleanup.click()
  await expect.poll(() => titles(profile)).toEqual(["Last month", "Last week", "running"])
  await expect.poll(() => diskSize(profile)).toBeLessThan(before - 7_000_000)
  await expect(cleanup).toBeDisabled()
  await expect(size).toHaveAttribute("title", new RegExp(String(diskSize(profile))))
  await period.selectOption("month")
  await expect(cleanup).toBeEnabled()
  await cleanup.click()
  await expect.poll(() => titles(profile)).toEqual(["Last week", "running"])
  await page.getByTestId("settings-back").click()
  await turn(profile, page, id, "still here")
  await expect.poll(() => saved(profile)).toEqual(["running", "still here"])
})

test("Settings still shows storage and reclaims a removed project's inactive chats while saving is off", async ({
  profile,
}) => {
  const page = await profile.launch()
  addChat(profile, "Old project", 40, 1_000_000)
  await page.getByTestId("project-item").click({ button: "right" })
  await page.getByTestId("project-remove").click()
  await expect(page.getByTestId("project-item")).toHaveCount(0)
  await settings(page)
  const save = page.getByTestId("settings-save-agent-chats")
  await save.click()
  await expect(save).toHaveAttribute("aria-checked", "false")
  await expect(page.getByTestId("settings-chat-size")).toBeVisible()
  await page.getByTestId("settings-chat-cleanup").click()
  await expect.poll(() => titles(profile)).toEqual([])
  await expect(page.getByTestId("settings-chat-cleanup")).toBeDisabled()
})

test("Settings opens and deletes a removed project's copy without touching the transcript", async ({
  profile,
}, info) => {
  const original = await previousInstall(profile, true)
  const question = "Which readings should we keep?"
  const answer = "Keep the morning and evening readings. The noon sensor was offline."
  const source = `${[
    { type: "user", uuid: "turn", message: { content: question } },
    { type: "assistant", uuid: "reply", message: { content: answer } },
  ]
    .map((row) => JSON.stringify(row))
    .join("\n")}\n`
  await writeFile(original, source)
  const page = await profile.launch()
  await expect.poll(() => saved(profile)).toEqual([question])
  await page.getByTestId("project-item").click({ button: "right" })
  await page.getByTestId("project-remove").click()
  await expect(page.getByTestId("project-item")).toHaveCount(0)
  const link = connectServer(profile.dir)
  try {
    expect(await link.client.chat.search.query({ query: question })).toEqual([])
  } finally {
    link.close()
  }
  await settings(page)
  await page.getByTestId("settings-removed-chats").click()
  const row = page.getByTestId("removed-chat-row")
  await expect(row).toContainText(question)
  await row.click()
  const view = page.getByTestId("removed-chat-view")
  await expect(view.getByTestId("chat-assistant")).toContainText(answer)
  await expect(view.getByRole("textbox")).toHaveCount(0)
  await view.screenshot({ path: info.outputPath("removed-project-chat.png") })
  await page.getByTestId("removed-chat-delete").click()
  expect(saved(profile)).toEqual([question])
  await page.getByTestId("removed-chat-confirm").click()
  await expect.poll(() => saved(profile)).toEqual([])
  await expect(row).toHaveCount(0)
  expect(await readFile(original, "utf8")).toBe(source)
})

test("The reminder starts at 500 MB, waits a month and can be turned off", async ({
  profile,
}, info) => {
  await profile.launch()
  await profile.stop()
  addChat(profile, "Field observations", 60, 499_999_999)
  addChat(profile, "Recent notes", 2, 100)
  const below = await profile.launch()
  await settings(below)
  await expect(below.getByTestId("settings-chat-size")).toBeVisible()
  await expect(below.getByTestId("chat-cleanup-offer")).toHaveCount(0)
  await profile.stop()
  addChat(profile, "Batch log", 60, 1)
  const page = await profile.launch()
  const offer = page.getByTestId("chat-cleanup-offer")
  await expect(offer).toBeVisible()
  await expect(offer).toContainText("500 MB")
  await offer.screenshot({ path: info.outputPath("chat-cleanup-offer.png") })
  await offer.getByRole("button", { name: "Not now" }).click()
  await expect(offer).toHaveCount(0)
  await profile.stop()
  const next = await profile.launch()
  await settings(next)
  await expect(next.getByTestId("chat-cleanup-offer")).toHaveCount(0)
  await profile.stop()
  const ageReminder = () => {
    const db = new Database(profile.chats)
    db.prepare("UPDATE chat_meta SET value=? WHERE key='cleanup-last-offer'").run(
      String(Date.now() - 40 * day),
    )
    db.close()
  }
  ageReminder()
  const again = await profile.launch()
  const reminder = again.getByTestId("chat-cleanup-offer")
  await reminder.getByRole("button", { name: "Don't show again" }).click()
  await expect(reminder).toHaveCount(0)
  await profile.stop()
  ageReminder()
  const hidden = await profile.launch()
  await settings(hidden)
  await expect(hidden.getByTestId("chat-cleanup-offer")).toHaveCount(0)
  expect(titles(profile)).toEqual(["Batch log", "Field observations", "Recent notes"])
  const before = diskSize(profile)
  await hidden.getByTestId("settings-chat-cleanup").click()
  await expect.poll(() => titles(profile), { timeout: 20_000 }).toEqual(["Recent notes"])
  await expect
    .poll(() => diskSize(profile), { timeout: 20_000 })
    .toBeLessThanOrEqual(before - 500_000_000)
})

test("The reminder frees space only after Clean up is clicked", async ({ profile }) => {
  await profile.launch()
  await profile.stop()
  addChat(profile, "Archive", 90, 500_000_000)
  addChat(profile, "Fresh", 1, 150)
  const page = await profile.launch()
  const offer = page.getByTestId("chat-cleanup-offer")
  await expect(offer).toBeVisible()
  expect(titles(profile)).toEqual(["Archive", "Fresh"])
  const before = diskSize(profile)
  await offer.getByRole("button", { name: "Clean up" }).click()
  await expect(offer).toHaveCount(0, { timeout: 20_000 })
  expect(titles(profile)).toEqual(["Fresh"])
  expect(diskSize(profile)).toBeLessThanOrEqual(before - 500_000_000)
  await profile.stop()
  await profile.launch()
  expect(titles(profile)).toEqual(["Fresh"])
})

for (const label of ["OpenCode", "Gemini"]) {
  test(`Clean up protects the ${label} stand-in until it exits`, async ({ profile }) => {
    const page = await profile.launch()
    if (label === "Gemini") {
      await page.keyboard.press("ControlOrMeta+p")
      await page.getByTestId("command-palette-input").fill("Run first-launch setup")
      await page.locator('[data-command-id="open-first-run-setup"]').click()
      await page.getByTestId("setup-agy-hooks").click()
      await expect(page.getByTestId("setup-agy-hooks-installed")).toBeVisible()
      await page.getByTestId("first-run-setup-finish").click()
    }
    await page.getByTestId("project-item").click()
    const sessionId = await startAgent(page, label)
    await turn(profile, page, sessionId, "Compute a mean")
    await expect.poll(() => saved(profile)).toEqual(["Compute a mean"])
    const db = new Database(profile.chats)
    db.prepare("UPDATE chats SET last_activity=1").run()
    db.close()
    addChat(profile, "Synthetic log", 68, 1000)
    await settings(page)
    const button = page.getByTestId("settings-chat-cleanup")
    await button.click()
    await expect.poll(() => titles(profile).length).toBe(1)
    expect(saved(profile)).toEqual(["Compute a mean"])
    const link = connectServer(profile.dir)
    try {
      await link.client.terminal.kill.mutate({ sessionId })
      await expect.poll(async () => (await link.client.chat.storage.query()).eligibleCount).toBe(1)
    } finally {
      link.close()
    }
    await page.getByTestId("settings-back").click()
    await settings(page)
    await button.click()
    await expect.poll(() => titles(profile)).toEqual([])
  })
}

test("Clean up skips the chat the Claude CLI reports as active outside PI Lab", async ({
  profile,
}) => {
  const source = await previousInstall(profile, true)
  const page = await profile.launch()
  await expect.poll(() => saved(profile)).toEqual(["past turn"])
  const db = new Database(profile.chats)
  db.prepare("UPDATE chats SET last_activity=1").run()
  const sessionId = db.prepare("SELECT conversation_id FROM chats").pluck().get()
  db.close()
  await writeFile(join(profile.dir, "active.json"), JSON.stringify([{ sessionId }]))
  addChat(profile, "Inactive", 50, 1_000_000)
  await settings(page)
  const clean = page.getByTestId("settings-chat-cleanup")
  await clean.click()
  await expect.poll(() => titles(profile)).toEqual(["past turn"])
  await writeFile(join(profile.dir, "active.json"), "[]")
  await clean.click()
  await expect.poll(() => titles(profile)).toEqual([])
  expect(await readFile(source, "utf8")).toContain("past turn")
})
