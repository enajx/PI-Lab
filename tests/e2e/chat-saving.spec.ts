import { appendFile, mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { Database, previousInstall, saved, startAgent, test, turn } from "./fixtures/chatProfile"
import { expect, type Page } from "./fixtures/playwright"

test.skip(process.platform === "win32", "POSIX stand-in")
test.beforeEach(() => test.setTimeout(120_000))

async function settings(page: Page) {
  await page.getByTestId("nav-settings").click()
  await page.getByTestId("settings-nav-agents").click()
  const toggle = page.getByTestId("settings-save-agent-chats")
  await expect(toggle).toBeEnabled()
  return toggle
}

test("An unusable chats.db shows a notice and the agent can still answer", async ({
  profile,
}, info) => {
  await mkdir(profile.chats)
  const page = await profile.launch()
  const notice = page.getByTestId("chat-saving-failed")
  await expect(notice).toBeVisible()
  await info.attach("failure-notice", {
    body: await notice.screenshot({ path: info.outputPath("failure-notice.png") }),
    contentType: "image/png",
  })
  await notice.getByRole("button", { name: "Dismiss" }).click()
  await settings(page)
  await expect(page.getByTestId("settings-section-agents")).toContainText(
    "PI Lab stopped saving chats",
  )
  await page.getByTestId("settings-back").click()
  await page.getByTestId("project-item").click()
  await turn(profile, page, await startAgent(page, "Claude Code"), "still working")
})

test("Turning saving off keeps saved chats and excludes a new session", async ({
  profile,
}, info) => {
  const page = await profile.launch()
  await page.getByTestId("project-item").click()
  const first = await startAgent(page, "Claude Code")
  await turn(profile, page, first, "keep this")
  await expect.poll(() => saved(profile)).toEqual(["keep this"])
  const toggle = await settings(page)
  await expect(toggle).toHaveAttribute("aria-checked", "true")
  await info.attach("save-agent-chats", {
    body: await toggle.locator("..").screenshot({ path: info.outputPath("save-agent-chats.png") }),
    contentType: "image/png",
  })
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-checked", "false")
  await page.getByTestId("settings-back").click()
  const id = await startAgent(page, "Claude Code", first)
  await turn(profile, page, id, "while off")
  expect(saved(profile)).toEqual(["keep this"])
  await settings(page)
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-checked", "true")
  await page.getByTestId("settings-back").click()
  await turn(profile, page, id, "after enabling")
  await turn(profile, page, await startAgent(page, "Claude Code", first, id), "new session")
  await expect.poll(() => saved(profile)).toContain("new session")
  await profile.stop()
  expect(saved(profile)).toEqual(["keep this", "new session"])
})

test("An upgrade imports past sessions only once, even across restarts", async ({ profile }) => {
  const path = await previousInstall(profile, true)
  await profile.launch()
  await expect.poll(() => saved(profile)).toEqual(["past turn"])
  await profile.stop()
  await appendFile(path, '{"type":"user","uuid":"after","message":{"content":"added later"}}\n')
  await profile.launch()
  await profile.stop()
  expect(saved(profile)).toEqual(["past turn"])
  const db = new Database(profile.chats, { readonly: true })
  try {
    expect(db.prepare("SELECT task_rel_path,task_id FROM chat_tasks").all()).toEqual([
      { task_rel_path: "tasks/TODO.md", task_id: "sample" },
    ])
  } finally {
    db.close()
  }
})

test("Turning saving off before an upgrade skips the import", async ({ profile }) => {
  await previousInstall(profile, false)
  const page = await profile.launch()
  const toggle = await settings(page)
  await expect(toggle).toHaveAttribute("aria-checked", "false")
  expect(saved(profile)).toEqual([])
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-checked", "true")
  await profile.stop()
  await profile.launch()
  await profile.stop()
  expect(saved(profile)).toEqual([])
})

test("A later terminal cannot copy a conversation from while saving was off", async ({
  profile,
}) => {
  const page = await profile.launch()
  await page.getByTestId("project-item").click()
  const toggle = await settings(page)
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-checked", "false")
  await page.getByTestId("settings-back").click()
  const first = await startAgent(page, "Claude Code")
  await turn(profile, page, first, "keep private")
  const local = new Database(join(profile.dir, "local.db"), { readonly: true })
  const conversation = local
    .prepare("SELECT conversation_id FROM agent_sessions WHERE session_id=?")
    .pluck()
    .get(first)
  local.close()
  expect(conversation).toBeTruthy()
  await settings(page)
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-checked", "true")
  await profile.stop()
  // The stand-in reports the same conversation from a new terminal, like a resume.
  await writeFile(
    join(profile.dir, "stand-in"),
    `#!/bin/sh\nexec '${process.execPath}' '${resolve("tests/e2e/fixtures/chatStandIn.cjs")}' claude --session-id '${conversation}' "$@"\n`,
  )
  const next = await profile.launch()
  await next.getByTestId("project-item").click()
  await turn(profile, next, await startAgent(next, "Claude Code", first), "resumed")
  await profile.stop()
  expect(saved(profile)).not.toContain("keep private")
})
