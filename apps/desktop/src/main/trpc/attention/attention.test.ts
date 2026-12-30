import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import {
  agentSessions,
  automationRuns,
  automations,
  projects,
  projectWorkflowRuns,
} from "@pi-lab/local-db"
import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import type { AttentionItem } from "../../../shared/attention"
import { createHarness, type Harness } from "../testHarness"

const DAY_MS = 86_400_000
const LIST = { experimentsRelPath: "EXPERIMENTS.md" }

let h: Harness

beforeEach(async () => {
  h = await createHarness()
})

afterEach(async () => {
  await h.dispose()
})

/** Open the harness repo as a project, recently active so it is not stale. */
async function openProject() {
  return h.caller.projects.open({ path: h.repoDir })
}

function kinds(items: AttentionItem[]) {
  return items.map((item) => item.kind).sort()
}

describe("attention router", () => {
  test("lists tasks in review, blocked tasks, and nothing for done or plain tasks", async () => {
    await writeFile(
      join(h.repoDir, "TODO.md"),
      [
        "# Work",
        "- [~] Check the ablation #status/review #priority/high",
        "- [ ] Write intro #id/intro #blocked-by/data",
        "- [ ] Collect data #id/data",
        "- [x] Old thing",
        "",
      ].join("\n"),
    )
    const project = await openProject()

    const items = await h.caller.attention.list(LIST)

    expect(kinds(items)).toEqual(["task-blocked", "task-review"])
    const review = items.find((item) => item.kind === "task-review")
    expect(review).toMatchObject({
      projectId: project.id,
      title: "Check the ablation",
      priority: "high",
      link: { to: "task", relPath: "TODO.md" },
      triage: null,
    })
    expect(items.find((item) => item.kind === "task-blocked")?.title).toBe("Write intro")
  })

  test("lists waiting agents but not working ones or a blank first prompt", async () => {
    const project = await openProject()
    const base = { projectId: project.id, agentId: "claude-code", waitingSince: 1_000 }
    h.db
      .insert(agentSessions)
      .values([
        { ...base, sessionId: "s-perm", state: "waiting", waitingReason: "permission" },
        { ...base, sessionId: "s-first", state: "waiting", waitingReason: "initial-prompt" },
        { ...base, sessionId: "s-work", state: "working" },
      ])
      .run()

    const items = await h.caller.attention.list(LIST)

    expect(items.map((item) => item.key)).toEqual(["agent-waiting:s-perm"])
    expect(items[0]).toMatchObject({ detail: "permission", since: 1_000 })
  })

  test("lists failed routines, failed workflows and failed experiments", async () => {
    const project = await openProject()
    const [automation] = h.db
      .insert(automations)
      .values({
        projectId: project.id,
        name: "Nightly fetch",
        agentId: "claude-code",
        prompt: "fetch",
        recurrenceRule: "FREQ=DAILY",
        timezone: "UTC",
      })
      .returning()
      .all()
    if (!automation) throw new Error("no automation")
    h.db
      .insert(automationRuns)
      .values({ automationId: automation.id, scheduledFor: 1, state: "failed", error: "boom" })
      .run()
    h.db
      .insert(projectWorkflowRuns)
      .values({ projectId: project.id, task: "summary", errorMessage: "timed out" })
      .run()
    await writeFile(
      join(h.repoDir, "EXPERIMENTS.md"),
      "| run | status |\n| --- | --- |\n| a | FAILED |\n| b | COMPLETED |\n",
    )

    const items = await h.caller.attention.list(LIST)

    expect(kinds(items)).toEqual(["experiments-failed", "routine-failed", "workflow-failed"])
    expect(items.find((item) => item.kind === "routine-failed")?.detail).toBe("boom")
    expect(items.find((item) => item.kind === "experiments-failed")?.detail).toBe("1")

    // A later run that did not fail clears the routine.
    h.db
      .insert(automationRuns)
      .values({ automationId: automation.id, scheduledFor: 2, state: "completed" })
      .run()
    expect(kinds(await h.caller.attention.list(LIST))).toEqual([
      "experiments-failed",
      "workflow-failed",
    ])
  })

  test("lists a near deadline and a stale project, and skips archived projects", async () => {
    const project = await openProject()
    const soon = new Date(Date.now() + 2 * DAY_MS).toISOString().slice(0, 10)
    h.db
      .update(projects)
      .set({ metadata: { deadline: soon }, lastOpenedAt: Date.now() - 10 * DAY_MS })
      .where(eq(projects.id, project.id))
      .run()

    expect(kinds(await h.caller.attention.list(LIST))).toEqual(["deadline", "stale"])

    h.db.update(projects).set({ archivedAt: Date.now() }).where(eq(projects.id, project.id)).run()
    expect(await h.caller.attention.list(LIST)).toEqual([])
  })

  test("a dismissed item comes back when it changes; a snoozed one after its time", async () => {
    const project = await openProject()
    const waiting = (sessionId: string, waitingSince: number) => ({
      projectId: project.id,
      agentId: "claude-code",
      sessionId,
      state: "waiting" as const,
      waitingReason: "question" as const,
      waitingSince,
    })
    h.db
      .insert(agentSessions)
      .values([waiting("s-a", 1), waiting("s-b", 1)])
      .run()
    const [a, b] = await h.caller.attention.list(LIST)
    if (!a || !b) throw new Error("expected two items")

    await h.caller.attention.dismiss(a)
    await h.caller.attention.snooze({ ...b, until: Date.now() + DAY_MS })
    const triaged = await h.caller.attention.list(LIST)
    expect(triaged.find((item) => item.key === a.key)?.triage).toEqual({
      dismissed: true,
      snoozedUntil: null,
    })
    expect(triaged.find((item) => item.key === b.key)?.triage?.snoozedUntil).toBeGreaterThan(
      Date.now(),
    )

    // The dismissed agent waits again (new fingerprint); the snooze has run out.
    h.db
      .update(agentSessions)
      .set({ waitingSince: 2 })
      .where(eq(agentSessions.sessionId, "s-a"))
      .run()
    await h.caller.attention.snooze({ ...b, until: Date.now() - 1 })
    expect((await h.caller.attention.list(LIST)).map((item) => item.triage)).toEqual([null, null])

    await h.caller.attention.dismiss({ ...b, fingerprint: "1" })
    await h.caller.attention.restore({ key: b.key })
    expect((await h.caller.attention.list(LIST)).map((item) => item.triage)).toEqual([null, null])
  })
})

test("attention uses the project's experiments file before the default", async () => {
  const project = await openProject()
  await writeFile(join(h.repoDir, "records.md"), "|id|status|\n|---|---|\n|trial|FAILED|")
  await h.caller.science.experiments.saveSetup({
    projectId: project.id,
    runsFile: "records.md",
    resultsFolder: null,
    structure: null,
  })
  expect(await h.caller.attention.list(LIST)).toMatchObject([
    { kind: "experiments-failed", title: "records.md", detail: "1" },
  ])
})
