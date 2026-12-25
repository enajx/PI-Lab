import { randomUUID } from "node:crypto"
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { openAnalysisExperiment } from "./fixtures/analysis"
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
test.beforeEach(() => test.setTimeout(120000))

const task = "Compare control samples"
const first = "Collect controls"
const second = "Check batch B"
const discussion = "Discuss control samples and the baseline run"

/** Three sessions in the same project, two on one task and one that only mentions it. */
async function history(profile: Profile) {
  const original = await previousInstall(profile, true)
  const repo = join(profile.dir, "sample")
  const recorded = basename(original, ".jsonl")
  const runner = randomUUID()
  const other = randomUUID()
  const db = new Database(join(profile.dir, "local.db"))
  try {
    db.prepare("UPDATE agent_sessions SET task_rel_path='TODO.md' WHERE id='past'").run()
    const add = db.prepare(`INSERT INTO agent_sessions
      (id,session_id,project_id,agent_id,state,exited_at,conversation_id,created_at,updated_at,task_rel_path,task_id)
      SELECT ?,?,id,'claude-code','exited',4,?,3,4,?,? FROM projects LIMIT 1`)
    add.run("batch", "batch", runner, "TODO.md", "sample")
    add.run("discussion", "discussion", other, null, null)
  } finally {
    db.close()
  }
  await writeFile(
    join(repo, "TODO.md"),
    `# TODO\n\n## Implementation\n\n- [ ] ${task} #id/sample\n`,
  )
  for (const name of ["control", "baseline"]) {
    await mkdir(join(repo, "results", name), { recursive: true })
    await writeFile(join(repo, "results", name, "measurements.csv"), "sample,reading\nA,4\nB,5\n")
  }
  const registry = join(repo, "EXPERIMENTS.md")
  await writeFile(
    registry,
    [
      "| id | status | PI Lab session |",
      "| --- | --- | --- |",
      `| control | COMPLETED | claude-code:${recorded} |`,
      "| baseline | COMPLETED | |",
      "",
    ].join("\n"),
  )
  const originals: string[] = []
  for (const [id, title, command] of [
    [recorded, first, "echo complete"],
    [runner, second, "uv run python train.py --experiment baseline"],
    [other, discussion, "echo 'python train.py --experiment baseline'"],
  ] as const) {
    const path = join(dirname(original), `${id}.jsonl`)
    originals.push(path)
    const lines = [
      { type: "user", uuid: "question", message: { content: title } },
      {
        type: "assistant",
        uuid: "command",
        message: {
          id: "launch",
          role: "assistant",
          content: [{ type: "tool_use", id: "cmd", name: "Bash", input: { command } }],
        },
      },
      {
        type: "user",
        uuid: "result",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "cmd", content: "complete" }],
        },
      },
      {
        type: "assistant",
        uuid: "answer",
        message: {
          id: "summary",
          role: "assistant",
          content:
            id === other
              ? "These runs use the same controls."
              : "Both control readings are in measurements.csv.\n\n| Sample | Reading |\n| --- | ---: |\n| A | 4 |\n| B | 5 |\n\nThe mean reading is 4.5.",
        },
      },
    ]
    await writeFile(
      path,
      `${lines.map((line, i) => JSON.stringify({ ...line, timestamp: new Date((id === runner ? 1795681800000 : 1795585500000) + i * 1000).toISOString() })).join("\n")}\n`,
    )
  }
  const before = await readFile(registry)
  const modified = (await stat(registry)).mtimeMs
  const page = await profile.launch()
  await expect.poll(() => saved(profile).length).toBe(3)
  for (const path of originals) await rm(path)
  return { page, registry, before, modified }
}

async function openTab(page: Page, tab: "analysis" | "tasks") {
  await page.locator(`[data-testid="science-nav-item"][data-science-tab="${tab}"]`).click()
}

async function openTask(page: Page) {
  await openTab(page, "tasks")
  await page.getByTestId("task-card").filter({ hasText: task }).click()
  await expect(page.getByTestId("todo-view").getByLabel("Title")).toHaveValue(task)
}

test("A task opens all its saved chats after transcript loss and links back to the same task", async ({
  profile,
}, info) => {
  const { page } = await history(profile)
  await openTask(page)
  const links = page.getByTestId("todo-chat")
  await expect(links).toHaveCount(2)
  await expect(links.filter({ hasText: discussion })).toHaveCount(0)
  await page.getByTestId("todo-view").getByRole("button", { name: "Open as pop-up" }).click()
  await expect(page.getByTestId("todo-popup").getByTestId("todo-chat")).toHaveCount(2)
  await links.first().scrollIntoViewIfNeeded()
  await page
    .getByTestId("todo-view")
    .screenshot({ path: info.outputPath("todo-chats.png"), animations: "disabled" })
  for (const title of [first, second]) {
    await links.filter({ hasText: title }).click()
    await expect(page.getByTestId("saved-chat")).toContainText(title)
    await page.getByTestId("saved-chat").getByTestId("chat-task-link").click()
    await expect(page.getByTestId("todo-view").getByLabel("Title")).toHaveValue(task)
  }
})

test("Attaching an idle session saves its task link without another turn", async ({ profile }) => {
  await writeFile(
    join(profile.dir, "sample", "TODO.md"),
    `# TODO\n\n## Implementation\n\n- [ ] ${task} #id/sample\n`,
  )
  const page = await profile.launch()
  await page.getByTestId("project-item").click()
  const id = await startAgent(page, "Codex")
  await turn(profile, page, id, "Measure the controls")
  await expect.poll(() => saved(profile)).toContain("Measure the controls")
  const connection = connectServer(profile.dir)
  try {
    const db = new Database(join(profile.dir, "local.db"), { readonly: true })
    const projectId = db.prepare("SELECT id FROM projects").pluck().get()
    db.close()
    await connection.client.sessions.linkTask.mutate({
      projectId,
      sessionId: id,
      task: { relPath: "TODO.md", id: "sample" },
    })
    await openTask(page)
    await expect(page.getByTestId("todo-chat")).toContainText("Measure the controls")
    await connection.client.terminal.kill.mutate({ sessionId: id })
  } finally {
    connection.close()
  }
  await profile.stop()
  const again = await profile.launch()
  await openTask(again)
  await expect(again.getByTestId("todo-chat")).toContainText("Measure the controls")
})

test("Analysis opens a recorded agent session and the saved chat returns to that experiment", async ({
  profile,
}, info) => {
  const { page } = await history(profile)
  await openTab(page, "analysis")
  await openAnalysisExperiment(page, "control")
  const link = page.getByTestId("experiment-chat")
  await expect(link).toHaveCount(1)
  await expect(link).toContainText(first)
  await expect(page.getByText("found by PI Lab", { exact: true })).toHaveCount(0)
  await link.click()
  const view = page.getByTestId("saved-chat")
  await expect(view).toContainText(first)
  const reverse = view.getByTestId("chat-experiment-link")
  await expect(reverse).toContainText("control")
  await view.screenshot({ path: info.outputPath("chat-links.png"), animations: "disabled" })
  await reverse.click()
  await expect(
    page.locator('[data-testid="analysis-experiment"][data-experiment="control"]'),
  ).toHaveAttribute("aria-expanded", "true")
  await expect(page.getByTestId("experiment-chat").filter({ hasText: first })).toBeVisible()
})

test("Only the launch links a missing session, and removing the guess lasts across restarts", async ({
  profile,
}, info) => {
  const { page, before, registry, modified } = await history(profile)
  await openTab(page, "analysis")
  await openAnalysisExperiment(page, "baseline")
  const link = page.getByTestId("experiment-chat")
  await expect(link).toHaveCount(1)
  await expect(link).toContainText(second)
  await expect(page.getByText("found by PI Lab", { exact: true })).toBeVisible()
  await openAnalysisExperiment(page, "control")
  await expect(page.getByTestId("experiment-chat").filter({ hasText: first })).toBeVisible()
  await page
    .getByTestId("analysis-files-column")
    .screenshot({ path: info.outputPath("experiment-chats.png"), animations: "disabled" })
  await page.locator('[data-testid="analysis-experiment"][data-experiment="control"]').click()
  await link.click()
  await expect(page.getByTestId("saved-chat")).toContainText(second)
  await page.getByTestId("saved-chat").getByTestId("chat-experiment-link").click()
  await page.getByTestId("experiment-chat-remove").click()
  await expect(link).toHaveCount(0)
  await profile.stop()
  const again = await profile.launch()
  await openTab(again, "analysis")
  await openAnalysisExperiment(again, "baseline")
  await openAnalysisExperiment(again, "control")
  await expect(again.getByTestId("experiment-chat").filter({ hasText: first })).toBeVisible()
  await expect(again.getByTestId("experiment-chat")).toHaveCount(1)
  expect(await readFile(registry)).toEqual(before)
  expect((await stat(registry)).mtimeMs).toBe(modified)
})

test("Correcting a found chat survives restart without changing the experiment file", async ({
  profile,
}) => {
  const { page, registry, before, modified } = await history(profile)
  await openTab(page, "analysis")
  await openAnalysisExperiment(page, "baseline")
  await expect(page.getByTestId("experiment-chat")).toContainText(second)
  await page.getByTestId("experiment-chat-change").click()
  await page.getByTestId("experiment-chat-choice").filter({ hasText: first }).click()
  await expect(page.getByTestId("experiment-chat")).toContainText(first)
  await profile.stop()
  const again = await profile.launch()
  await openTab(again, "analysis")
  await openAnalysisExperiment(again, "baseline")
  await expect(again.getByTestId("experiment-chat")).toHaveCount(1)
  await expect(again.getByTestId("experiment-chat")).toContainText(first)
  await expect(again.getByText("found by PI Lab", { exact: true })).toHaveCount(0)
  expect(await readFile(registry)).toEqual(before)
  expect((await stat(registry)).mtimeMs).toBe(modified)
})

for (const label of ["OpenCode", "Gemini"]) {
  test(`The ${label} stand-in has a current session reference for a run`, async ({ profile }) => {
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
    await turn(profile, page, id, "Run the comparison")
    await expect.poll(() => saved(profile)).toContain("Run the comparison")
    const hooks = join(profile.dir, "agent-hooks")
    const [folder] = await readdir(hooks)
    if (!folder) throw new Error("Missing the session's hook folder")
    expect(await readdir(join(hooks, folder))).toContain("chat-reference")
    const ref = await readFile(join(hooks, folder, "chat-reference"), "utf8")
    const db = new Database(profile.chats, { readonly: true })
    try {
      expect(ref).toBe(
        db.prepare("SELECT agent_id || ':' || conversation_id FROM chats").pluck().get(),
      )
    } finally {
      db.close()
    }
    const repo = join(profile.dir, "sample")
    await writeFile(
      join(repo, "EXPERIMENTS.md"),
      `| id | PI Lab session | status |\n|---|---|---|\n| sample | ${ref} | RUNNING |\n`,
    )
    await mkdir(join(repo, "results", "sample"), { recursive: true })
    await writeFile(join(repo, "results", "sample", "data.csv"), "n\n1\n")
    await openTab(page, "analysis")
    await openAnalysisExperiment(page, "sample")
    await page.getByTestId("experiment-chat").click()
    await expect(page.getByTestId("saved-chat")).toContainText("Run the comparison")
  })
}

test("An open live chat picks up a new experiment at the end of a turn", async ({ profile }) => {
  const page = await profile.launch()
  await page.evaluate(() => localStorage.setItem("pi-lab.terminalChat", "true"))
  await page.getByTestId("project-item").click()
  const id = await startAgent(page, "Claude Code")
  await turn(profile, page, id, "Check the control samples")
  await expect.poll(() => saved(profile)).toContain("Check the control samples")
  await page.getByTestId("session-view-chat").click()
  await expect(page.getByTestId("chat-assistant")).toContainText("Echo: Check the control samples")
  const hooks = join(profile.dir, "agent-hooks")
  const [folder] = await readdir(hooks)
  if (!folder) throw Error("Missing hook folder")
  const ref = await readFile(join(hooks, folder, "chat-reference"), "utf8")
  const repo = join(profile.dir, "sample")
  await writeFile(
    join(repo, "EXPERIMENTS.md"),
    `| id | PI Lab session | status |\n|---|---|---|\n| controls | ${ref} | RUNNING |\n`,
  )
  await mkdir(join(repo, "results", "controls"), { recursive: true })
  await writeFile(join(repo, "results", "controls", "readings.csv"), "sample,value\nA,10\n")
  const input = page.getByTestId("chat-input")
  await input.fill("Record the measurements")
  await input.press("Enter")
  await expect(page.getByTestId("chat-assistant").last()).toContainText(
    "Echo: Record the measurements",
  )
  const link = page.getByTestId("chat-experiment-link")
  await expect(link).toContainText("controls")
  await link.click()
  await expect(page.getByTestId("experiment-chat")).toContainText("Check the control samples")
})
