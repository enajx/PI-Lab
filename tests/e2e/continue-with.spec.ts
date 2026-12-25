import { existsSync } from "node:fs"
import { readdir, readFile, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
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

test.skip(process.platform === "win32", "POSIX stand-ins")
test.beforeEach(() => test.setTimeout(120_000))

/** A main conversation from before the upgrade. Long messages put the early answer out of reach. */
async function history(profile: Profile, long: boolean): Promise<string> {
  const path = await previousInstall(profile, true)
  const rows: { type: string; message: { content: unknown } }[] = []
  const line = (type: string, content: unknown) => rows.push({ type, message: { content } })
  line("user", "Check the sample data for missing values and duplicates.")
  line("assistant", "The original reference sample was Violet-431.")
  line("assistant", [
    { type: "tool_use", id: "sample", name: "Read", input: { file_path: "samples.csv" } },
  ])
  line("user", [
    { type: "tool_result", tool_use_id: "sample", content: "Calibration record 55998" },
  ])
  if (long) {
    for (let i = 0; i < 100; i++)
      line("assistant", `Sample comparison ${i}. ${"Each row has a unique ID. ".repeat(90)}`)
  }
  line("user", "Which samples have no temperature reading?")
  line("assistant", "A-017 and B-056, both in the control group.")
  await writeFile(
    path,
    `${rows.map((row, i) => JSON.stringify({ ...row, uuid: String(i) })).join("\n")}\n`,
  )
  return path
}

/** Inspect PI Lab's actual link after the target agent has assigned its conversation id. */
function link(profile: Profile) {
  const db = new Database(profile.chats, { readonly: true })
  try {
    return db
      .prepare(`SELECT a.agent_id AS source, b.agent_id AS target, a.id AS sourceId, b.id AS targetId
      FROM chats a JOIN chats b ON b.continued_from=a.id`)
      .get()
  } finally {
    db.close()
  }
}

/** Find the two private files by their launch arguments, never from their contents. */
async function contextFiles(profile: Profile) {
  const argv = await readFile(join(profile.dir, "argv.log"), "utf8")
  expect(argv).not.toContain("Violet-431")
  expect(argv).not.toContain("edited for the new session")
  expect(argv).not.toContain("mcp_servers.pi_lab")
  const paths = [...argv.matchAll(/"([^"\n]+\.txt)"/g)].map((m) => m[1] as string)
  expect(paths).toHaveLength(2)
  for (const file of paths) {
    expect(file.startsWith(`${join(profile.dir, "agent-hooks")}/`)).toBe(true)
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect((await stat(dirname(file))).mode & 0o777).toBe(0o700)
  }
  const contents = await Promise.all(paths.map((file) => readFile(file, "utf8")))
  return { paths, contents }
}

async function openList(page: Page) {
  await page.getByTestId("central-add-menu").click()
  await page.getByTestId("central-add-past-sessions").click()
  await expect(page.getByTestId("past-sessions")).toBeVisible()
}

async function start(page: Page, target: string) {
  const dialog = page.getByTestId("continue-with-dialog")
  await expect(dialog).toContainText(/text only/i)
  await dialog.getByLabel(target, { exact: true }).locator("..").click()
  await dialog
    .getByRole("button", { name: `Start ${target}`, exact: true })
    .click({ timeout: 15000 })
  await expect(dialog).toBeHidden()
  const terminal = page.locator('[data-testid="terminal"]:visible')
  await expect(terminal).toContainText(`${target} stand-in`, { timeout: 20000 })
  const id = await terminal.getAttribute("data-session-id")
  if (!id) throw Error("Missing new terminal")
  return id
}

test("Continue with from Past sessions gives Codex edited text, keeps Claude's chat and links both ways", async ({
  profile,
}, info) => {
  const path = await history(profile, false)
  const before = await readFile(path, "utf8")
  const page = await profile.launch()
  await page.getByTestId("project-item").click()
  await openList(page)
  const list = page.getByTestId("past-sessions")
  const action = list.getByTestId("past-chat-continue-with")
  await expect(action).toBeVisible()
  await list.screenshot({ path: info.outputPath("continue-with-list.png") })
  await action.click()
  const dialog = page.getByTestId("continue-with-dialog")
  await expect(dialog.getByLabel("Claude Code", { exact: true })).toHaveCount(0)
  const text = dialog.getByTestId("continue-with-text")
  await expect(text).toHaveValue(/Violet-431/)
  await expect(text).not.toHaveValue(/Calibration record/)
  await text.fill((await text.inputValue()).replace("Violet-431", "edited for the new session"))
  const id = await start(page, "Codex")
  const { paths, contents } = await contextFiles(profile)
  const brief = contents.find((text) => text.includes("edited for the new session"))
  expect(brief).not.toContain("Violet-431")
  const original = contents.find((text) => text.includes("Violet-431"))
  expect(original).toContain("Calibration record 55998")
  await turn(profile, page, id, "Which sample?")
  await expect.poll(() => link(profile)).toMatchObject({ source: "claude-code", target: "codex" })
  const back = page.getByTestId("continued-from").filter({ visible: true })
  await expect(back).toContainText("Claude Code")
  await back.click()
  const view = page.locator('[data-testid="saved-chat"]:visible')
  await expect(view).toContainText("Violet-431")
  await expect(view).not.toContainText("edited for the new session")
  await expect(view.getByTestId("continued-to")).toContainText("Codex")
  await view.screenshot({ path: info.outputPath("continue-with-links.png") })
  await view.getByTestId("continued-to").click()
  await expect(view).toContainText("Which sample?")
  await expect(view.getByTestId("continued-from")).toContainText("Claude Code")
  const { client, close } = connectServer(profile.dir)
  try {
    await client.terminal.kill.mutate({ sessionId: id })
  } finally {
    close()
  }
  await expect.poll(() => paths.some((file) => existsSync(file))).toBe(false)
  expect(await readFile(path, "utf8")).toBe(before)
})

test("A long saved chat keeps its first request and recent turns and removes the private files after restart", async ({
  profile,
}, info) => {
  await history(profile, true)
  const page = await profile.launch(true)
  await page.getByTestId("project-item").click()
  await openList(page)
  await page.getByTestId("past-chat-row").click()
  const action = page.getByTestId("saved-chat").getByTestId("past-chat-continue-with")
  await expect(action).toBeVisible()
  await action.click()
  const dialog = page.getByTestId("continue-with-dialog")
  const text = dialog.getByTestId("continue-with-text")
  await expect(text).toHaveValue(/Check the sample data/)
  await expect(text).toHaveValue(/B-056/)
  await expect(text).not.toHaveValue(/Violet-431|Calibration record/)
  await expect(dialog).toContainText(/first request and recent messages/i)
  await expect(dialog.getByTestId("start-branch")).toBeVisible({ timeout: 12000 })
  await dialog.screenshot({ path: info.outputPath("continue-with.png") })
  const id = await start(page, "Codex")
  const { paths, contents } = await contextFiles(profile)
  const complete = contents.find((value) => value.includes("Violet-431"))
  expect(complete).toContain("Sample comparison 0.")
  expect(complete).toContain("Sample comparison 99.")
  expect(complete).toContain("Calibration record 55998")
  await turn(profile, page, id, "Keep the late result")
  await expect.poll(() => link(profile)).toBeTruthy()
  await profile.stop()
  await profile.launch()
  const { client, close } = connectServer(profile.dir)
  try {
    await expect
      .poll(async () => (await client.terminal.list.query()).some((s) => s.id === id && s.alive))
      .toBe(true)
    expect(paths.every((file) => existsSync(file))).toBe(true)
    await client.terminal.kill.mutate({ sessionId: id })
    await expect.poll(() => paths.some((file) => existsSync(file))).toBe(false)
    const { sourceId, targetId } = link(profile)
    await client.chat.deleteSaved.mutate({ chatId: sourceId })
    expect((await client.chat.saved.query({ chatId: targetId })).items).toHaveLength(2)
    expect(link(profile)).toBeUndefined()
  } finally {
    close()
  }
})

test("A live Codex chat continues in Claude Code without ending the original", async ({
  profile,
}) => {
  const page = await profile.launch()
  await page.evaluate(() => localStorage.setItem("pi-lab.terminalChat", "true"))
  await page.getByTestId("project-item").click()
  const original = await startAgent(page, "Codex")
  await turn(profile, page, original, "Continue the temperature check")
  await expect.poll(() => saved(profile)).toContain("Continue the temperature check")
  await page.getByTestId("session-view-chat").click()
  const action = page.getByTestId("session-continue-with")
  await expect(action).toBeVisible()
  await action.click()
  const dialog = page.getByTestId("continue-with-dialog")
  await expect(dialog.getByLabel("Codex", { exact: true })).toHaveCount(0)
  await expect(dialog.getByTestId("continue-with-text")).toHaveValue(
    /Continue the temperature check/,
  )
  await dialog.getByTestId("start-main").check()
  const next = await start(page, "Claude Code")
  expect(next).not.toBe(original)
  await turn(profile, page, next, "Confirm that result")
  await expect.poll(() => link(profile)).toMatchObject({ source: "codex", target: "claude-code" })
  const { client, close } = connectServer(profile.dir)
  try {
    const live = (await client.terminal.list.query()).filter((s) => s.alive).map((s) => s.id)
    expect(live).toEqual(expect.arrayContaining([original, next]))
  } finally {
    close()
  }
})

test("A Claude usage limit offers Continue with in the terminal and overload does not", async ({
  profile,
}, info) => {
  const page = await profile.launch()
  await page.getByTestId("project-item").click()
  const id = await startAgent(page, "Claude Code")
  await turn(profile, page, id, "Check your results")
  await expect.poll(() => saved(profile)).toContain("Check your results")
  const root = join(profile.dir, "agent-hooks")
  const [dir] = await readdir(root)
  if (!dir) throw Error("Missing hook folder")
  const file = join(root, dir, "failure.json")
  const fail = async (error: string) => {
    await writeFile(file, JSON.stringify({ hook_event_name: "StopFailure", error }))
    await expect.poll(() => existsSync(file)).toBe(false)
  }
  const limit = page.getByTestId("chat-usage-limit")
  await fail("server_error")
  await expect(limit).toHaveCount(0)
  await fail("rate_limit")
  await expect(limit).toContainText(/limit/i)
  await limit.screenshot({ path: info.outputPath("continue-with-limit.png") })
  await limit.getByRole("button", { name: /Continue with/ }).click()
  await expect(page.getByTestId("continue-with-text")).toHaveValue(/Check your results/)
  await page.keyboard.press("Escape")
  await turn(profile, page, id, "Back to work")
  await expect(limit).toHaveCount(0)
})

for (const agent of ["Gemini", "OpenCode"]) {
  test(`Continue with gives the ${agent} stand-in private files and links its chat`, async ({
    profile,
  }) => {
    await history(profile, false)
    const page = await profile.launch()
    if (agent === "Gemini") {
      await page.keyboard.press("ControlOrMeta+p")
      await page.getByTestId("command-palette-input").fill("Run first-launch setup")
      await page.locator('[data-command-id="open-first-run-setup"]').click()
      await page.getByTestId("setup-agy-hooks").click()
      await expect(page.getByTestId("setup-agy-hooks-installed")).toBeVisible()
      await page.getByTestId("first-run-setup-finish").click()
    }
    await page.getByTestId("project-item").click()
    await openList(page)
    await page.getByTestId("past-chat-continue-with").click({ timeout: 5000 })
    const id = await start(page, agent)
    const { paths, contents } = await contextFiles(profile)
    const args = (await readFile(join(profile.dir, "argv.log"), "utf8")).split("\n")
    if (agent === "Gemini")
      expect(args[args.indexOf("--add-dir") + 1]).toBe(dirname(paths[0] as string))
    else expect(args[args.indexOf("--prompt") + 1]).toContain("excerpt.txt")
    expect(contents.every((text) => text.includes("Violet-431"))).toBe(true)
    await turn(profile, page, id, "Review the temperature")
    await expect
      .poll(() => link(profile))
      .toMatchObject({ source: "claude-code", target: agent === "Gemini" ? "gemini" : "opencode" })
    const { client, close } = connectServer(profile.dir)
    try {
      await client.terminal.kill.mutate({ sessionId: id })
      await expect.poll(() => paths.some((file) => existsSync(file))).toBe(false)
    } finally {
      close()
    }
  })
}

test("An agent started from Tasks can continue with another agent in Project view", async ({
  profile,
}) => {
  await writeFile(
    join(profile.dir, "sample", "TODO.md"),
    "# TODO\n\n## Implementation\n\n- [ ] Compare samples\n",
  )
  const page = await profile.launch()
  await page.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  const frame = page
    .locator('[data-testid^="task-card-frame-"]')
    .filter({ hasText: "Compare samples" })
  await frame.hover({ timeout: 12000 })
  await frame.getByRole("button", { name: "Agent", exact: true }).click()
  await page.getByLabel("Agent to start").selectOption({ label: "Claude Code" })
  await page.getByLabel("Main checkout").check()
  await page.getByRole("button", { name: "Start", exact: true }).click()
  const card = page.locator('[data-testid="central-session"]:visible')
  await expect(card.getByTestId("terminal")).toContainText("Claude Code stand-in")
  const id = await card.getByTestId("terminal").getAttribute("data-session-id")
  if (!id) throw Error("Missing session")
  await turn(profile, page, id, "Check the control data")
  await expect.poll(() => saved(profile)).toContain("Check the control data")
  const root = join(profile.dir, "agent-hooks")
  const [dir] = await readdir(root)
  if (!dir) throw Error("Missing hook folder")
  await writeFile(
    join(root, dir, "failure.json"),
    JSON.stringify({ hook_event_name: "StopFailure", error: "rate_limit" }),
  )
  await expect(card.getByTestId("chat-usage-limit")).toBeVisible()
  await card.getByTestId("session-continue-with").click()
  const dialog = page.getByTestId("continue-with-dialog")
  await expect(dialog.getByTestId("continue-with-text")).toHaveValue(/Check the control data/)
  await dialog.getByTestId("start-main").check()
  const next = await start(page, "Codex")
  await turn(profile, page, next, "Double check")
  await expect.poll(() => link(profile)).toMatchObject({ source: "claude-code", target: "codex" })
})
