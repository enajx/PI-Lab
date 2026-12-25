import { existsSync } from "node:fs"
import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import {
  Database,
  type Profile,
  previousInstall,
  saved,
  startAgent,
  test,
  turn,
  waitForAgentReady,
} from "./fixtures/chatProfile"
import { expect, type Page } from "./fixtures/playwright"
import { connectServer } from "./fixtures/serverClient"

test.skip(process.platform === "win32", "POSIX stand-in")
test.beforeEach(() => test.setTimeout(120_000))

/** Open the current project's saved chats from the central panel. */
async function pastSessions(page: Page): Promise<void> {
  await page.getByTestId("central-add-menu").click()
  await page.getByTestId("central-add-past-sessions").click({ timeout: 5000 })
  await expect(page.getByTestId("past-sessions")).toBeVisible()
}

test("Past sessions opens from the project menu and palette and reads a missing transcript", async ({
  profile,
}, info) => {
  const path = await previousInstall(profile, true)
  const page = await profile.launch()
  await expect.poll(() => saved(profile)).toEqual(["past turn"])
  await rm(path)
  await page.getByTestId("project-item").click()
  await pastSessions(page)
  const row = page.getByTestId("past-chat-row")
  await expect(row).toContainText("past turn")
  await expect(row).toContainText("Claude Code")
  await expect(row).toContainText(/\d+\s*B/)
  await row.click()
  await expect(page.getByTestId("saved-chat")).toContainText("past turn")
  await expect(page.getByTestId("chat-input")).toHaveCount(0)
  await expect(page.getByTestId("terminal")).toHaveCount(0)
  await page.getByTestId("past-chat-continue").click()
  const dialog = page.getByTestId("past-chat-dialog")
  await expect(dialog).toContainText(/new session/i)
  await expect(dialog).toContainText(/not the same|different session|separate session/i)
  await dialog.screenshot({ path: info.outputPath("past-sessions-missing.png") })
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await page.keyboard.press("ControlOrMeta+p")
  await page.getByTestId("quick-find-input").fill("Past sessions", { timeout: 5000 })
  await page.keyboard.press("Enter")
  await expect(page.getByTestId("past-sessions")).toBeVisible()
  await row.click()
  await page.getByTestId("past-chat-continue").click()
  await page.getByTestId("past-chat-confirm").click()
  await waitForAgentReady(page.locator('[data-testid="terminal"]:visible'), "Claude Code")
  const folder = join(profile.dir, "agent-hooks")
  const names = await readdir(folder)
  expect(names).toHaveLength(1)
  const file = join(folder, names[0] ?? "", "history.txt")
  expect((await stat(file)).mode & 0o777).toBe(0o600)
  expect(await readFile(file, "utf8")).toContain("past turn")
  const args = await readFile(join(profile.dir, "argv.log"), "utf8")
  expect(args).toContain(file)
  expect(args).not.toContain("past turn")
  expect(args).not.toContain("--resume")
  await profile.stop()
  await profile.launch()
  await expect.poll(() => existsSync(file)).toBe(false)
})

test("Delete removes only PI Lab's copy and stays deleted after restart", async ({
  profile,
}, info) => {
  const path = await previousInstall(profile, true)
  const original = await readFile(path)
  const page = await profile.launch()
  await page.getByTestId("project-item").click()
  await pastSessions(page)
  const row = page.getByTestId("past-chat-row")
  await row.click()
  await page.getByTestId("past-chat-delete").click()
  const dialog = page.getByTestId("past-chat-dialog")
  await expect(dialog).toContainText(/agent|Claude Code/i)
  await expect(dialog).toContainText(/copy|transcript/i)
  await dialog.screenshot({ path: info.outputPath("past-sessions-delete.png") })
  await page.getByTestId("past-chat-confirm").click()
  await expect.poll(() => saved(profile)).toEqual([])
  await expect(page.getByTestId("saved-chat")).toBeHidden()
  await profile.stop()
  const next = await profile.launch()
  await next.getByTestId("project-item").click()
  await pastSessions(next)
  await expect(next.getByTestId("past-chat-row")).toHaveCount(0)
  expect(saved(profile)).toEqual([])
  expect(await readFile(path)).toEqual(original)
})

/** Count terminal sessions linked to the same saved conversation after a resume. */
function conversations(
  profile: Profile,
): { chatId: string; conversationId: string; projectId: string; links: number }[] {
  const db = new Database(profile.chats, { readonly: true })
  try {
    return db
      .prepare(`SELECT c.id AS chatId, c.conversation_id AS conversationId,
      c.project_id AS projectId, count(s.session_id) AS links
      FROM chats c LEFT JOIN chat_sessions s ON s.chat_id=c.id GROUP BY c.id`)
      .all()
  } finally {
    db.close()
  }
}

for (const label of ["Claude Code", "Codex", "Gemini", "OpenCode"]) {
  test(`Past sessions resumes ${label} in its original conversation and focuses a running session`, async ({
    profile,
  }, info) => {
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
    const id = await startAgent(page, label)
    await turn(profile, page, id, "Compare the two samples")
    await expect.poll(() => saved(profile)).toEqual(["Compare the two samples"])
    const chat = conversations(profile)[0]
    if (!chat) throw Error("No saved conversation")
    await pastSessions(page)
    const row = page.getByTestId("past-chat-row")
    await expect(row).toHaveCount(0)
    const { client, close } = connectServer(profile.dir)
    try {
      const { chatId, projectId } = chat
      await expect(client.chat.pastSessions.query({ projectId })).resolves.toEqual([])
      await expect(client.chat.deleteSaved.mutate({ chatId })).rejects.toThrow(
        /running|active|open/i,
      )
      await client.terminal.write.mutate({ sessionId: id, data: "quit" })
      await page.waitForTimeout(600)
      await client.terminal.write.mutate({ sessionId: id, data: "\r" })
      await expect
        .poll(async () => (await client.chat.pastSessions.query({ projectId })).length)
        .toBe(1)
      await pastSessions(page)
      await expect(row).toContainText("Compare the two samples")
      await expect(row).toContainText(label)
      if (label === "Claude Code")
        await page
          .getByTestId("past-sessions")
          .screenshot({ path: info.outputPath("past-sessions.png") })
      await row.click()
      const view = page.getByTestId("saved-chat")
      await expect(view).toContainText("Echo: Compare the two samples")
      if (label === "Claude Code")
        await view.screenshot({ path: info.outputPath("past-sessions-chat.png") })
      await page.getByTestId("past-chat-continue").click()
      const dialog = page.getByTestId("past-chat-dialog")
      await expect(dialog).toContainText(/resume/i)
      await expect(dialog).toContainText(/outside|elsewhere|another terminal/i)
      await page.getByTestId("past-chat-confirm").click()
      const terminal = page.locator('[data-testid="terminal"]:visible')
      await waitForAgentReady(terminal, label)
      const resumed = await terminal.getAttribute("data-session-id")
      if (!resumed || resumed === id) throw Error("The resumed conversation has no new terminal")
      await turn(profile, page, resumed, "Show the difference")
      await expect
        .poll(() => saved(profile))
        .toEqual(["Compare the two samples", "Show the difference"])
      await expect.poll(() => conversations(profile)).toEqual([{ ...chat, links: 2 }])
      await expect(client.chat.continueSaved.mutate({ chatId })).resolves.toMatchObject({
        status: "live",
        sessionId: resumed,
      })
      await page
        .getByRole("tab", { name: `history:chat:${chatId}`, exact: true })
        .getByTestId("central-tab-select")
        .filter({ hasText: "Compare the two samples" })
        .click({ timeout: 5000 })
      await expect(page.getByTestId("past-chat-delete")).toBeDisabled()
      await page.getByTestId("past-chat-continue").click()
      await expect(terminal).toHaveAttribute("data-session-id", resumed)
      await expect(dialog).toBeHidden()
      await expect(client.chat.pastSessions.query({ projectId })).resolves.toEqual([])
      await expect(client.chat.deleteSaved.mutate({ chatId })).rejects.toThrow(
        /running|active|open/i,
      )
      expect(conversations(profile)).toEqual([{ ...chat, links: 2 }])
    } finally {
      close()
    }
  })
}

test("Continue refuses an active external Claude session, even if it opened after the dialog", async ({
  profile,
}) => {
  await previousInstall(profile, true)
  const page = await profile.launch()
  await expect.poll(() => saved(profile)).toEqual(["past turn"])
  const chat = conversations(profile)[0]
  if (!chat) throw Error("No conversation")
  const { client, close } = connectServer(profile.dir)
  try {
    const { chatId, conversationId } = chat
    await expect(client.chat.continueSaved.mutate({ chatId })).resolves.toMatchObject({
      status: "confirm",
      mode: "resume",
    })
    await writeFile(
      join(profile.dir, "active.json"),
      JSON.stringify([{ sessionId: conversationId, status: "idle" }]),
    )
    await expect(
      client.chat.continueSaved.mutate({ chatId, confirm: true, confirmedMode: "resume" }),
    ).rejects.toThrow(/outside|another terminal|elsewhere/i)
    expect(conversations(profile)).toEqual([chat])
    await expect(page.getByTestId("terminal")).toHaveCount(0)
  } finally {
    close()
  }
})
