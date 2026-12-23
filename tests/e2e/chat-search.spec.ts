import { rm, writeFile } from "node:fs/promises"
import {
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
test.beforeEach(() => test.setTimeout(120000))

/** The original is gone before the copy is searched. Match midway through a long conversation. */
async function oldConversation(profile: Profile): Promise<Page> {
  const path = await previousInstall(profile, true)
  const messages = Array.from({ length: 80 }, (_, i) => ({
    type: "user",
    uuid: `turn-${i}`,
    timestamp: new Date(1700000000000 + i * 1000).toISOString(),
    message: {
      content:
        i === 35
          ? "Measure learning rate. 模型学习率太高。学習率を調整します。"
          : i === 0
            ? "Compare model settings"
            : `Compare the measurements for run ${i}`,
    },
  }))
  const lines = [
    ...messages,
    {
      type: "assistant",
      uuid: "command",
      message: {
        id: "call",
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "command",
            name: "Bash",
            input: { command: `printf '${"sample ".repeat(60)}orchardprobe'` },
          },
        ],
      },
    },
    {
      type: "user",
      uuid: "result",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "command", content: "outputonlytoken" }],
      },
    },
  ]
  await writeFile(path, `${lines.map((item) => JSON.stringify(item)).join("\n")}\n`)
  const page = await profile.launch()
  await expect.poll(() => saved(profile).length).toBe(80)
  await rm(path)
  return page
}

test("Search chats opens the matching message in a saved chat and forgets a deleted chat", async ({
  profile,
}, info) => {
  const page = await oldConversation(profile)
  await page.getByTestId("project-item").click()
  await page.getByTestId("central-add-menu").click()
  await page.getByTestId("central-add-past-sessions").click()
  const input = page.getByTestId("chat-search-input")
  await expect(input).toBeVisible()
  const hit = page.getByTestId("chat-search-hit")
  await input.fill("measurements")
  await expect(hit).toHaveCount(50)
  await page.getByTestId("chat-search-more").click()
  await expect(hit).toHaveCount(78)
  for (const term of ["学习率", "学習率", "learning rate"]) {
    await input.fill(term)
    await expect(hit).toHaveCount(1)
    await expect(hit).toContainText(term)
  }
  await expect(hit).toContainText("Claude Code")
  await expect(hit).toContainText("sample")
  await page.getByTestId("central-panel").screenshot({ path: info.outputPath("search-chats.png") })
  await hit.click()
  const match = page.locator('[data-chat-match="true"]')
  await expect(match).toContainText("模型学习率太高")
  await expect(match).toBeInViewport()
  await expect(page.getByTestId("terminal")).toHaveCount(0)
  await page.getByTestId("central-panel").screenshot({ path: info.outputPath("chat-match.png") })
  await page.getByTestId("past-chat-delete").click()
  await page.getByTestId("past-chat-confirm").click()
  await expect.poll(() => saved(profile)).toEqual([])
  await input.fill("learning rate")
  await expect(page.getByTestId("chat-search-empty")).toBeVisible()
  await expect(hit).toHaveCount(0)
})

test("The project palette searches tool commands and leaves tool output out", async ({
  profile,
}) => {
  const page = await oldConversation(profile)
  await page.getByTestId("project-item").click()
  await expect(page.getByTestId("central-add-menu")).toBeVisible()
  await page.keyboard.press("ControlOrMeta+p")
  await page.getByTestId("quick-find-input").fill("Search chats")
  await expect(
    page.getByTestId("quick-find-item").filter({ hasText: "Search chats" }),
  ).toBeVisible()
  await page.keyboard.press("Enter")
  const input = page.getByTestId("chat-search-input")
  await expect(input).toBeFocused()
  await input.fill("outputonlytoken")
  await expect(page.getByTestId("chat-search-empty")).toBeVisible()
  await input.fill("orchardprobe")
  const hit = page.getByTestId("chat-search-hit")
  await expect(hit).toHaveCount(1)
  await expect(hit).toContainText("orchardprobe")
  await hit.click()
  await expect(
    page
      .getByTestId("chat-work")
      .getByText(/orchardprobe/)
      .first(),
  ).toBeInViewport()
  await expect(page.getByTestId("terminal")).toHaveCount(0)
})

test("The global palette starts Search chats without an open project", async ({ profile }) => {
  const page = await oldConversation(profile)
  await page.keyboard.press("ControlOrMeta+p")
  await page.getByTestId("command-palette-input").fill("Search chats")
  const command = page.locator('[data-command-id="search-chats"]')
  await expect(command).toBeVisible()
  await command.click()
  const input = page.getByTestId("chat-search-input")
  await input.fill("学习")
  await page.getByTestId("chat-search-hit").click()
  await expect(page.getByTestId("saved-chat").getByText(/模型学习率太高/)).toBeInViewport()
})

test("Search chats returns the saved replies from both agy and OpenCode", async ({ profile }) => {
  const page = await profile.launch()
  await page.keyboard.press("ControlOrMeta+p")
  await page.getByTestId("command-palette-input").fill("Run first-launch setup")
  await page.locator('[data-command-id="open-first-run-setup"]').click()
  await page.getByTestId("setup-agy-hooks").click()
  await expect(page.getByTestId("setup-agy-hooks-installed")).toBeVisible()
  await page.getByTestId("first-run-setup-finish").click()
  await page.getByTestId("project-item").click()
  const { client, close } = connectServer(profile.dir)
  try {
    const sessions: string[] = []
    for (const label of ["Gemini", "OpenCode"]) {
      const sessionId = await startAgent(page, label, ...sessions)
      sessions.push(sessionId)
      await turn(profile, page, sessionId, `Collect rainfall data with ${label}`)
      await client.terminal.write.mutate({ sessionId, data: "quit" })
      await page.waitForTimeout(600)
      await client.terminal.write.mutate({ sessionId, data: "\r" })
      await expect.poll(() => saved(profile).length).toBe(sessions.length)
    }
  } finally {
    close()
  }
  await page.getByTestId("central-add-menu").click()
  await page.getByTestId("central-add-past-sessions").click()
  const input = page.getByTestId("chat-search-input")
  await expect(input).toBeVisible()
  await input.fill("rainfall")
  const hits = page.getByTestId("chat-search-hit").filter({ hasText: "Echo:" })
  await expect(hits).toHaveCount(2)
  await expect(hits.filter({ hasText: "Gemini" })).toHaveCount(1)
  await hits.filter({ hasText: "OpenCode" }).click()
  await expect(page.locator('[data-chat-match="true"]')).toContainText(
    "Echo: Collect rainfall data with OpenCode",
  )
})
