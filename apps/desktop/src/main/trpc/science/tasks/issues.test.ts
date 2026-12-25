import { chmod, copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { runGit } from "../../../git"
import { createHarness, type Harness } from "../../testHarness"
import { issueSyncsIdle, watchIssueSync } from "./issues"

// Every gh call goes to the stand-in GitHub CLI (tests/support/gh-standin.cjs) on PATH:
// a fake repository kept in a JSON file. No real gh and no network.
const STANDIN = join(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "..",
  "..",
  "..",
  "tests",
  "support",
  "gh-standin.cjs",
)

interface StandinIssue {
  title: string
  body: string
  state: "OPEN" | "CLOSED"
  labels: string[]
  assignees: string[]
  comments?: Array<{ author: string; body: string; createdAt: string }>
}
interface StandinState {
  issues: Record<string, StandinIssue>
  labels: string[]
  users?: string[]
  fail?: string
}

let h: Harness
let ghDir: string
let previousPath: string | undefined
let stopWatch: (() => void) | null = null

async function ghState(): Promise<StandinState> {
  return JSON.parse(await readFile(join(ghDir, "gh-state.json"), "utf8")) as StandinState
}
async function setGhState(state: StandinState): Promise<void> {
  await writeFile(join(ghDir, "gh-state.json"), JSON.stringify(state))
}
async function ghCalls(): Promise<string[][]> {
  const log = await readFile(join(ghDir, "gh-calls.log"), "utf8").catch(() => "")
  return log
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[])
}
function issue(fields: Partial<StandinIssue> & { title: string }): StandinIssue {
  return { body: "", state: "OPEN", labels: [], assignees: [], comments: [], ...fields }
}
async function todo(): Promise<string> {
  return readFile(join(h.repoDir, "TODO.md"), "utf8")
}
async function openProject(content: string) {
  await writeFile(join(h.repoDir, "TODO.md"), content)
  const project = await h.caller.projects.open({ path: h.repoDir })
  return project
}
async function taskTitled(title: string) {
  const listing = await h.caller.science.tasks.list()
  const task = listing.tasks.find((candidate) => candidate.title === title)
  if (!task) throw new Error(`No task ${title}`)
  return task
}

beforeEach(async () => {
  h = await createHarness()
  await runGit(h.repoDir, ["remote", "add", "origin", "git@github.com:example/repo.git"])
  ghDir = await mkdtemp(join(tmpdir(), "pi-gh-"))
  await copyFile(STANDIN, join(ghDir, "gh"))
  await chmod(join(ghDir, "gh"), 0o755)
  await setGhState({ issues: {}, labels: ["bug"], users: ["alice", "bob"] })
  previousPath = process.env.PATH
  process.env.PATH = `${ghDir}:${previousPath}`
  stopWatch = watchIssueSync({ context: () => h.context, logger: console })
})

afterEach(async () => {
  stopWatch?.()
  await issueSyncsIdle()
  process.env.PATH = previousPath
  await h.dispose()
  await rm(ghDir, { recursive: true, force: true })
})

describe("GitHub issues sync", () => {
  test("links a task to an issue, asks which side to keep, and keeps GitHub's values", async () => {
    await setGhState({
      issues: { "7": issue({ title: "Fix the loader", body: "Crash on empty files." }) },
      labels: [],
    })
    const project = await openProject("# Work\n\n- [ ] Fix loader crash #id/t1\n")
    const task = await taskTitled("Fix loader crash")
    const found = await h.caller.science.tasks.searchIssues({
      projectId: project.id,
      query: "loader",
    })
    expect(found).toEqual([{ number: 7, title: "Fix the loader", state: "OPEN" }])

    await h.caller.science.tasks.linkIssue({
      projectId: project.id,
      relPath: "TODO.md",
      expectedRevision: task.revision,
      selector: { id: "t1" },
      issue: 7,
    })
    expect(await todo()).toContain("- [ ] Fix loader crash #id/t1 #status/planned #issue/7\n")
    const linked = await taskTitled("Fix loader crash")
    expect(linked.issue).toBe(7)
    expect(linked.issueSync?.url).toBe("https://github.com/example/repo/issues/7")
    expect(linked.issueSync?.conflict).toEqual({
      fields: ["title", "body"],
      todo: { title: "Fix loader crash", body: "" },
      github: { title: "Fix the loader", body: "Crash on empty files." },
    })
    // Nothing is overwritten until the user chooses.
    expect((await ghState()).issues["7"]?.title).toBe("Fix the loader")

    await h.caller.science.tasks.resolveIssueConflict({
      projectId: project.id,
      relPath: "TODO.md",
      issue: 7,
      keep: "github",
    })
    expect(await todo()).toContain(
      "- [ ] Fix the loader #id/t1 #status/planned #issue/7\n  Crash on empty files.\n",
    )
    expect((await taskTitled("Fix the loader")).issueSync?.conflict).toBeNull()
  })

  test("creates an issue from a task and pushes later TODO edits right away", async () => {
    const project = await openProject(
      "# Work\n\n- [ ] Plot loss #id/t2 #label/bug #label/ml #owner/alice\n  Use log scale.\n",
    )
    const task = await taskTitled("Plot loss")
    await h.caller.science.tasks.createIssue({
      projectId: project.id,
      relPath: "TODO.md",
      expectedRevision: task.revision,
      selector: { id: "t2" },
    })
    expect(await todo()).toContain("#issue/1")
    const created = (await ghState()).issues["1"]
    expect(created).toMatchObject({
      title: "Plot loss",
      body: "Use log scale.",
      state: "OPEN",
      labels: ["bug", "ml"],
      assignees: ["alice"],
    })
    // The missing label was created in the repository.
    expect((await ghState()).labels).toContain("ml")

    // An edit in PI Lab is pushed without waiting for the next pull.
    const linked = await taskTitled("Plot loss")
    await h.caller.science.tasks.update({
      projectId: project.id,
      relPath: "TODO.md",
      expectedRevision: linked.revision,
      selector: { id: "t2" },
      title: "Plot loss curves",
      status: "done",
    })
    await issueSyncsIdle()
    expect((await ghState()).issues["1"]).toMatchObject({
      title: "Plot loss curves",
      state: "CLOSED",
    })
  })

  test("pulls a closed issue, a new title, labels and assignee into the TODO Markdown", async () => {
    await setGhState({
      issues: { "3": issue({ title: "Train", body: "Details.", labels: ["bug"] }) },
      labels: ["bug", "ready"],
      users: ["bob"],
    })
    const project = await openProject(
      "# Work\n\n- [~] Train #id/t3 #status/wip #label/bug #issue/3\n  Details.\n",
    )
    await h.caller.science.tasks.syncIssues()
    expect((await taskTitled("Train")).issueSync?.conflict).toBeNull()

    const state = await ghState()
    state.issues["3"] = issue({
      title: "Train the model",
      body: "Details.",
      state: "CLOSED",
      labels: ["bug", "ready", "good first issue"],
      assignees: ["bob"],
    })
    await setGhState(state)
    await h.caller.science.tasks.syncIssues()
    expect(await todo()).toContain(
      "- [x] Train the model #id/t3 #status/done #label/bug #label/ready #owner/bob #issue/3\n",
    )
    // A label with a space can't be a tag: it stays on GitHub only, not removed by a push.
    const listed = await taskTitled("Train the model")
    await h.caller.science.tasks.update({
      projectId: project.id,
      relPath: "TODO.md",
      expectedRevision: listed.revision,
      selector: { id: "t3" },
      title: "Train the model again",
    })
    await issueSyncsIdle()
    expect((await ghState()).issues["3"]?.labels).toEqual(["bug", "ready", "good first issue"])
  })

  test("a field changed on both sides is a conflict; keeping the TODO value sends it", async () => {
    await setGhState({ issues: { "4": issue({ title: "Eval" }) }, labels: [] })
    const project = await openProject("# Work\n\n- [ ] Eval #id/t4 #issue/4\n")
    await h.caller.science.tasks.syncIssues()
    const state = await ghState()
    if (state.issues["4"]) state.issues["4"].title = "Eval on GitHub"
    await setGhState(state)
    stopWatch?.()
    stopWatch = null
    const task = await taskTitled("Eval")
    await h.caller.science.tasks.update({
      projectId: project.id,
      relPath: "TODO.md",
      expectedRevision: task.revision,
      selector: { id: "t4" },
      title: "Eval in TODO",
    })
    await h.caller.science.tasks.syncIssues()
    const conflicted = await taskTitled("Eval in TODO")
    expect(conflicted.issueSync?.conflict).toEqual({
      fields: ["title"],
      todo: { title: "Eval in TODO" },
      github: { title: "Eval on GitHub" },
    })
    expect((await ghState()).issues["4"]?.title).toBe("Eval on GitHub")

    await h.caller.science.tasks.resolveIssueConflict({
      projectId: project.id,
      relPath: "TODO.md",
      issue: 4,
      keep: "todo",
    })
    expect((await ghState()).issues["4"]?.title).toBe("Eval in TODO")
    expect((await taskTitled("Eval in TODO")).issueSync?.conflict).toBeNull()
  })

  test("imports open issues that no task links, escaping headings and checkboxes", async () => {
    await setGhState({
      issues: {
        "1": issue({ title: "Already linked" }),
        "2": issue({
          title: "Add CSV export",
          body: "## Steps\r\n- [ ] write\r\n- [x] read\r\n   \r\nDone.",
          labels: ["bug"],
          assignees: ["alice"],
        }),
        "3": issue({ title: "Old", state: "CLOSED" }),
      },
      labels: ["bug"],
    })
    const project = await openProject("# Work\n\n- [ ] Linked #id/a #issue/1\n")
    expect(await h.caller.science.tasks.importIssues({ projectId: project.id })).toEqual({
      imported: 1,
      limited: false,
    })
    const content = await todo()
    expect(content).toMatch(
      /- \[ \] Add CSV export #id\/\w+ #status\/planned #label\/bug #owner\/alice #issue\/2\n {2}\\## Steps\n {2}- \\\[ \] write\n {2}- \\\[x\] read\n {2}\n {2}Done\.\n/,
    )
    expect(content).not.toContain("Old")
    // The escaped body is read as the same body: a sync sends nothing back.
    const before = (await ghCalls()).length
    await h.caller.science.tasks.syncIssues()
    expect((await ghCalls()).slice(before).filter((call) => call[1] === "edit")).toEqual([])
    expect((await taskTitled("Add CSV export")).issueSync?.conflict).toBeNull()
    expect((await h.caller.science.tasks.list()).tasks.map((task) => task.title)).toEqual([
      "Linked",
      "Add CSV export",
    ])
  })

  test("an agent as owner with no GitHub assignee stays as it is and is not sent", async () => {
    const agent = h.context.agentCatalog[0]?.id ?? "missing"
    await setGhState({ issues: { "5": issue({ title: "Run" }) }, labels: [] })
    await openProject(`# Work\n\n- [ ] Run #id/t5 #owner/${agent} #issue/5\n`)
    await h.caller.science.tasks.syncIssues()
    await h.caller.science.tasks.syncIssues()
    expect((await ghState()).issues["5"]?.assignees).toEqual([])
    expect(await todo()).toContain(`#owner/${agent} #issue/5\n`)
    const task = await taskTitled("Run")
    expect(task.issueSync?.conflict).toBeNull()
    expect(task.issueSync?.error).toBeNull()
  })

  test("an agent as owner with another GitHub assignee is a conflict with Keep GitHub preselected", async () => {
    const agent = h.context.agentCatalog[0]?.id ?? "missing"
    await setGhState({ issues: { "5": issue({ title: "Run", assignees: ["alice"] }) }, labels: [] })
    const project = await openProject("# Work\n\n- [ ] Run #id/t5 #owner/alice #issue/5\n")
    await h.caller.science.tasks.syncIssues()
    // An old start wrote the agent id as owner after the last sync.
    const task = await taskTitled("Run")
    await h.caller.science.tasks.update({
      projectId: project.id,
      relPath: "TODO.md",
      expectedRevision: task.revision,
      selector: { id: "t5" },
      owner: agent,
    })
    await issueSyncsIdle()
    await h.caller.science.tasks.syncIssues()
    expect((await ghState()).issues["5"]?.assignees).toEqual(["alice"])
    expect((await taskTitled("Run")).issueSync?.conflict).toEqual({
      fields: ["assignee"],
      todo: { assignee: agent },
      github: { assignee: "alice" },
      preselect: "github",
    })

    await h.caller.science.tasks.resolveIssueConflict({
      projectId: project.id,
      relPath: "TODO.md",
      issue: 5,
      keep: "github",
    })
    expect(await todo()).toContain("- [ ] Run #id/t5 #status/planned #owner/alice #issue/5\n")
    expect((await taskTitled("Run")).issueSync?.conflict).toBeNull()
  })

  test("a first link of a task owned by an agent to an assigned issue asks too", async () => {
    const agent = h.context.agentCatalog[0]?.id ?? "missing"
    await setGhState({ issues: { "6": issue({ title: "Plot", assignees: ["bob"] }) }, labels: [] })
    await openProject(`# Work\n\n- [ ] Plot #id/t6 #owner/${agent} #issue/6\n`)
    await h.caller.science.tasks.syncIssues()
    expect((await taskTitled("Plot")).issueSync?.conflict).toMatchObject({
      fields: ["assignee"],
      preselect: "github",
    })
  })

  test("keeping the TODO for an agent owner leaves the task as it is and sends no agent id", async () => {
    const agent = h.context.agentCatalog[0]?.id ?? "missing"
    await setGhState({ issues: { "6": issue({ title: "Plot", assignees: ["bob"] }) }, labels: [] })
    const project = await openProject(`# Work\n\n- [ ] Plot #id/t6 #owner/${agent} #issue/6\n`)
    await h.caller.science.tasks.syncIssues()
    await h.caller.science.tasks.resolveIssueConflict({
      projectId: project.id,
      relPath: "TODO.md",
      issue: 6,
      keep: "todo",
    })
    await h.caller.science.tasks.syncIssues()
    expect(await todo()).toContain(`#owner/${agent} #issue/6\n`)
    expect((await taskTitled("Plot")).issueSync?.conflict).toBeNull()
    // The TODO names no person, so the issue's assignee is removed.
    expect((await ghState()).issues["6"]?.assignees).toEqual([])
    const calls = (await ghCalls()).flat()
    expect(calls).not.toContain(agent)
  })

  test("a code fence in an issue body does not hide the tasks after it", async () => {
    await setGhState({
      issues: { "2": issue({ title: "Logs", body: "Logs:\n```\nerror here" }) },
      labels: [],
    })
    const project = await openProject("# Work\n\n- [ ] First #id/a\n")
    await h.caller.science.tasks.importIssues({ projectId: project.id })
    await writeFile(join(h.repoDir, "TODO.md"), `${await todo()}\n## Later\n\n- [ ] After #id/b\n`)
    expect((await h.caller.science.tasks.list()).tasks.map((task) => task.title)).toEqual([
      "First",
      "Logs",
      "After",
    ])
    // The escaped fence reads back as the same body: nothing is sent back.
    const before = (await ghCalls()).length
    await h.caller.science.tasks.syncIssues()
    expect((await ghCalls()).slice(before).filter((call) => call[1] === "edit")).toEqual([])
  })

  test("an owner GitHub refuses as assignee does not stop the other fields", async () => {
    await setGhState({ issues: { "5": issue({ title: "Run" }) }, labels: [], users: [] })
    const project = await openProject("# Work\n\n- [ ] Run #id/t5 #issue/5\n")
    await h.caller.science.tasks.syncIssues()
    const task = await taskTitled("Run")
    await h.caller.science.tasks.update({
      projectId: project.id,
      relPath: "TODO.md",
      expectedRevision: task.revision,
      selector: { id: "t5" },
      title: "Run it",
      owner: "nobody",
    })
    await issueSyncsIdle()
    expect((await ghState()).issues["5"]?.title).toBe("Run it")
    expect((await taskTitled("Run it")).issueSync?.error).toMatch(/nobody/)
  })

  test("a pull written to the TODO file does not start a second sync", async () => {
    await setGhState({ issues: { "3": issue({ title: "Train" }) }, labels: [] })
    await openProject("# Work\n\n- [ ] Train #id/t3 #issue/3\n")
    await h.caller.science.tasks.syncIssues()
    const state = await ghState()
    if (state.issues["3"]) state.issues["3"].title = "Train more"
    await setGhState(state)
    const before = (await ghCalls()).length
    await h.caller.science.tasks.syncIssues()
    await issueSyncsIdle()
    expect(await todo()).toContain("- [ ] Train more #id/t3")
    expect((await ghCalls()).slice(before).filter((call) => call[1] === "view")).toHaveLength(1)
  })

  test("shows the issue comments read-only", async () => {
    await setGhState({
      issues: {
        "6": issue({
          title: "Comments",
          comments: [{ author: "bob", body: "Looks good", createdAt: "2026-12-01T10:00:00Z" }],
        }),
      },
      labels: [],
    })
    const project = await openProject("# Work\n\n- [ ] Comments #issue/6\n")
    expect(await h.caller.science.tasks.issueComments({ projectId: project.id, issue: 6 })).toEqual(
      [{ author: "bob", body: "Looks good", createdAt: "2026-12-01T10:00:00Z" }],
    )
  })

  test("without gh, or signed out, the sync says so on the task and changes nothing", async () => {
    await openProject("# Work\n\n- [ ] Offline #id/t8 #issue/8\n")
    process.env.PATH = "/usr/bin:/bin"
    await h.caller.science.tasks.syncIssues()
    expect((await taskTitled("Offline")).issueSync?.error).toMatch(/GitHub CLI \(gh\) not found/)

    process.env.PATH = `${ghDir}:${previousPath}`
    await setGhState({
      issues: {},
      labels: [],
      fail: "To get started with GitHub CLI, please run:  gh auth login",
    })
    await h.caller.science.tasks.syncIssues()
    expect((await taskTitled("Offline")).issueSync?.error).toMatch(/not signed in.*gh auth login/)
    await expect(
      h.caller.science.tasks.searchIssues({
        projectId: (await taskTitled("Offline")).projectId,
        query: "",
      }),
    ).rejects.toThrow(/not signed in/)
    expect(await todo()).toBe("# Work\n\n- [ ] Offline #id/t8 #issue/8\n")
  })
})

test("asks for a GitHub remote before issue import and connects without replacing origin", async () => {
  await runGit(h.repoDir, ["remote", "remove", "origin"])
  const project = await openProject("# Work\n\n- [ ] Import target #id/t1\n")
  await expect(h.caller.science.tasks.importIssues({ projectId: project.id })).rejects.toThrow(
    "Add a GitHub remote",
  )
  await runGit(h.repoDir, ["remote", "add", "origin", "git@example.org:example/repo.git"])
  await expect(
    h.caller.projects.addGitHubRemote({ id: project.id, url: "https://github.com/example/../" }),
  ).rejects.toThrow("Enter a GitHub repository URL")
  const github = "git@github.com:example/repo.git"
  await h.caller.projects.addGitHubRemote({ id: project.id, url: github })
  await h.caller.projects.addGitHubRemote({ id: project.id, url: github })
  expect((await runGit(h.repoDir, ["remote"])).stdout.trim().split("\n")).toEqual([
    "github",
    "origin",
  ])
  expect((await runGit(h.repoDir, ["remote", "get-url", "origin"])).stdout.trim()).toBe(
    "git@example.org:example/repo.git",
  )
  expect((await runGit(h.repoDir, ["remote", "get-url", "github"])).stdout.trim()).toBe(github)
})
