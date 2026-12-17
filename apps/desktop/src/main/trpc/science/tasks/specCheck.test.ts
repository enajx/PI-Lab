// Spec check of TODO items and the autonomous start: createCaller over a temp
// SQLite DB with real migrations, a real temp git repo and an in-process
// pty-daemon with a fake long-lived agent. The one-shot run of the check is a
// stubbed runner that returns a fixed verdict; no real agent CLI starts.
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { TerminalAgent } from "@pi-lab/shared"
import { afterEach, describe, expect, test } from "vitest"
import type {
  NonInteractiveProcessInput,
  NonInteractiveProcessResult,
} from "../../../automations/nonInteractiveRunner"
import { runGit } from "../../../git"
import { createHarness, type Harness, LONG_FAKE_AGENT } from "../../testHarness"
import { runAutoSpecChecks } from "./autoChecks"
import { parseSpecVerdict, specCheckPrompt } from "./specCheck"

/** A fake agent that runs interactively and has a one-shot mode. */
const AGENT: TerminalAgent = { ...LONG_FAKE_AGENT, oneShotArgs: ["-e", ""] }

const TODO = ["# TODO", "", "- [ ] Plot the loss curves #id/t1 #review/changes", ""].join("\n")

let h: Harness | null = null

afterEach(async () => {
  await h?.dispose()
  h = null
})

const ok = (stdout: string): NonInteractiveProcessResult => ({
  code: 0,
  signal: null,
  error: null,
  stdout,
  stderr: "",
})

/** A harness whose one-shot runs print the given results in turn; returns its calls. */
async function setUp(results: NonInteractiveProcessResult[]) {
  const calls: NonInteractiveProcessInput[] = []
  h = await createHarness([AGENT], {
    runNonInteractiveProcess: async (input) => {
      calls.push(input)
      const result = results[Math.min(calls.length, results.length) - 1]
      if (!result) throw new Error("no result")
      return { completion: Promise.resolve(result) }
    },
  })
  await writeFile(join(h.repoDir, "TODO.md"), TODO)
  await runGit(h.repoDir, ["add", "."])
  await runGit(h.repoDir, [
    "-c",
    "user.name=PI Lab Test",
    "-c",
    "user.email=test@pi-lab.local",
    "commit",
    "-qm",
    "fixture",
  ])
  const project = await h.caller.projects.open({ path: h.repoDir })
  await h.caller.agents.setProjectChoice({ projectId: project.id, agentId: AGENT.id })
  return { harness: h, projectId: project.id, calls }
}

const READY = ok('{"ready": true, "questions": []}')
const NEEDS_INPUT = ok(
  'The item has no done check.\n{"ready": false, "questions": ["How do we know it is done?"]}',
)

describe("spec check", () => {
  test("a verdict is kept and shown on the listed task until the item's text changes", async () => {
    const { harness, projectId, calls } = await setUp([READY])
    const check = await harness.caller.science.tasks.checkSpec({
      projectId,
      title: "Plot the loss curves",
      details: "",
      force: false,
    })
    expect(check).toMatchObject({ state: "ready", questions: [], error: null })
    // The same text is not checked again.
    await harness.caller.science.tasks.checkSpec({
      projectId,
      title: "Plot the loss curves",
      details: "",
      force: false,
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.cwd).toBe(harness.repoDir)
    const listed = await harness.caller.science.tasks.list()
    expect(listed.tasks.find((task) => task.id === "t1")?.check).toMatchObject({ state: "ready" })

    // New details: no verdict for the new text.
    await writeFile(
      join(harness.repoDir, "TODO.md"),
      TODO.replace("#review/changes\n", "#review/changes\n  Use a log scale.\n"),
    )
    const relisted = await harness.caller.science.tasks.list()
    expect(relisted.tasks.find((task) => task.id === "t1")?.check).toBeNull()
  })

  test("an item that needs input lists the questions; Check again runs the check anew", async () => {
    const { harness, projectId, calls } = await setUp([NEEDS_INPUT, READY])
    const first = await harness.caller.science.tasks.checkSpec({
      projectId,
      title: "Plot the loss curves",
      details: "",
      force: false,
    })
    expect(first).toMatchObject({
      state: "needs-input",
      questions: ["How do we know it is done?"],
    })
    const again = await harness.caller.science.tasks.checkSpec({
      projectId,
      title: "Plot the loss curves",
      details: "",
      force: true,
    })
    expect(again.state).toBe("ready")
    expect(calls).toHaveLength(2)
  })

  test("a run that fails, or prints no verdict, is a failed check with the reason", async () => {
    const { harness, projectId } = await setUp([
      { code: 1, signal: null, error: null, stdout: "", stderr: "not signed in" },
      ok("I think it is fine."),
    ])
    const failed = await harness.caller.science.tasks.checkSpec({
      projectId,
      title: "Plot the loss curves",
      details: "",
      force: false,
    })
    expect(failed.state).toBe("failed")
    expect(failed.error).toContain("not signed in")
    const noVerdict = await harness.caller.science.tasks.checkSpec({
      projectId,
      title: "Plot the loss curves",
      details: "",
      force: true,
    })
    expect(noVerdict.state).toBe("failed")
    expect(noVerdict.error).toContain("no verdict")
  })

  test("the prompt has the item, the checklist, the strictness and the user's own lines", async () => {
    const { harness, projectId, calls } = await setUp([READY])
    await harness.caller.settings.updateEditor({
      specCheckStrictness: "strict",
      specCheckChecklist: ["Names the figure file"],
    })
    await harness.caller.science.tasks.checkSpec({
      projectId,
      title: "Plot the loss curves",
      details: "Use a log scale.",
      force: false,
    })
    const prompt = calls[0]?.args.at(-1) ?? ""
    expect(prompt).toContain("Plot the loss curves")
    expect(prompt).toContain("Use a log scale.")
    expect(prompt).toContain("Done check")
    expect(prompt).toContain("Strict")
    expect(prompt).toContain("Names the figure file")
  })
})

describe("verdict and prompt", () => {
  test("the last JSON object of the reply is the verdict, also inside a code fence", () => {
    expect(
      parseSpecVerdict(
        'First {"ready": true}\n```json\n{"ready": false, "questions": ["Which data?"]}\n```\n',
      ),
    ).toEqual({ ready: false, questions: ["Which data?"] })
  })

  test("not ready with no questions, or no JSON at all, is an error", () => {
    expect(() => parseSpecVerdict('{"ready": false, "questions": []}')).toThrow(/no questions/)
    expect(() => parseSpecVerdict("All good")).toThrow(/no verdict/)
  })

  test("each strictness has its own instruction", () => {
    const prompt = (strictness: "lenient" | "normal" | "strict") =>
      specCheckPrompt({ title: "T", details: "", strictness, checklist: [] })
    expect(new Set([prompt("lenient"), prompt("normal"), prompt("strict")]).size).toBe(3)
  })
})

describe("autonomous start", () => {
  test("an item that needs input does not start; the check's questions come back", async () => {
    const { harness, projectId } = await setUp([NEEDS_INPUT])
    const result = await harness.caller.science.tasks.startAutonomous({
      projectId,
      relPath: "TODO.md",
      selector: { id: "t1" },
      agentId: AGENT.id,
    })
    expect(result).toMatchObject({
      started: false,
      check: { state: "needs-input", questions: ["How do we know it is done?"] },
    })
    expect(await readFile(join(harness.repoDir, "TODO.md"), "utf8")).toBe(TODO)
    expect(await harness.caller.sessions.taskSessions()).toEqual([])
  })

  test("a ready item is marked WIP for the agent, which starts in a new worktree with the task", async () => {
    const { harness, projectId } = await setUp([READY])
    const result = await harness.caller.science.tasks.startAutonomous({
      projectId,
      relPath: "TODO.md",
      selector: { id: "t1" },
      agentId: AGENT.id,
    })
    expect(result.started).toBe(true)
    expect(await readFile(join(harness.repoDir, "TODO.md"), "utf8")).toBe(
      ["# TODO", "", `- [~] Plot the loss curves #id/t1 #status/wip #owner/${AGENT.id}`, ""].join(
        "\n",
      ),
    )
    const sessions = await harness.caller.sessions.taskSessions()
    expect(sessions).toEqual([
      expect.objectContaining({ projectId, taskRelPath: "TODO.md", taskId: "t1", live: true }),
    ])
    const workspaces = await harness.caller.workspaces.list({ projectId })
    const workspace = workspaces.find((entry) => entry.id === sessions[0]?.workspaceId)
    expect(workspace?.kind).toBe("worktree")
  })
})

describe("autonomous start with the default agent", () => {
  test("no agent given starts the project's default agent, as the spec check uses", async () => {
    const { harness, projectId } = await setUp([READY])
    const result = await harness.caller.science.tasks.startAutonomous({
      projectId,
      relPath: "TODO.md",
      selector: { id: "t1" },
      agentId: null,
    })
    expect(result.started).toBe(true)
    const [session] = await harness.caller.sessions.taskSessions()
    expect(session?.agentId).toBe(AGENT.id)
  })
})

describe("automatic checks", () => {
  test("with automatic checks on for the project, open items without a verdict are checked once", async () => {
    const { harness, projectId, calls } = await setUp([READY])
    await writeFile(
      join(harness.repoDir, "TODO.md"),
      `${TODO}- [x] Old work #id/t2\n- [~] Running work #id/t3 #status/wip\n`,
    )
    // Off: nothing is checked.
    await runAutoSpecChecks(harness.context)
    expect(calls).toHaveLength(0)
    await harness.caller.settings.updateEditor({ specCheckAutoProjects: [projectId] })
    await runAutoSpecChecks(harness.context)
    // Only the planned item; done and WIP items are not checked.
    expect(calls).toHaveLength(1)
    expect(calls[0]?.args.at(-1)).toContain("Plot the loss curves")
    await runAutoSpecChecks(harness.context)
    expect(calls).toHaveLength(1)
  })

  test("the global setting checks every project", async () => {
    const { harness, calls } = await setUp([READY])
    await harness.caller.settings.updateEditor({ specCheckAuto: true })
    await runAutoSpecChecks(harness.context)
    expect(calls).toHaveLength(1)
  })
})
