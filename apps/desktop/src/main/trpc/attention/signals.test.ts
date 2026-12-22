import { existsSync } from "node:fs"
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import type { AttentionItem } from "../../../shared/attention"
import { createHarness, type Harness } from "../testHarness"
import { runDueSignals } from "./signals"

const LIST = { experimentsRelPath: "EXPERIMENTS.md" }
const MINUTE_MS = 60_000

let h: Harness

beforeEach(async () => {
  h = await createHarness()
})

afterEach(async () => {
  await h.dispose()
})

async function openProject() {
  return h.caller.projects.open({ path: h.repoDir })
}

/** Write an executable fixture script into the project and return its command. */
async function script(name: string, body: string): Promise<string> {
  const path = join(h.repoDir, name)
  await writeFile(path, `#!/bin/sh\n${body}\n`)
  await chmod(path, 0o755)
  return `./${name}`
}

async function signalItems(): Promise<AttentionItem[]> {
  const items = await h.caller.attention.list(LIST)
  return items.filter((item) => item.kind === "signal")
}

async function writeRepoSignals(signals: unknown): Promise<void> {
  await mkdir(join(h.repoDir, ".pi-lab"), { recursive: true })
  await writeFile(join(h.repoDir, ".pi-lab", "config.json"), JSON.stringify({ signals }))
}

describe("custom signals", () => {
  test("a global signal's JSON lines become items, run in the project root with its env", async () => {
    const project = await openProject()
    await writeFile(join(h.repoDir, "status.txt"), "diverged")
    const command = await script(
      "check.sh",
      [
        `echo '{"id":"loss","title":"Loss is '"$(cat status.txt)"'","detail":"'"$PI_LAB_PROJECT_ID"'","priority":"high","link":"https://example.com/run/1"}'`,
        "echo ''",
        `echo '{"id":"path","title":"'"$PI_LAB_PROJECT_PATH"'"}'`,
      ].join("\n"),
    )
    await h.caller.attention.signals.save({
      name: "Training",
      command,
      intervalMinutes: 30,
      projectIds: null,
    })

    await runDueSignals(h.context, Date.now())
    const items = await signalItems()

    expect(items).toHaveLength(2)
    expect(items.find((item) => item.title === "Loss is diverged")).toMatchObject({
      key: `signal:${project.id}:Training:loss`,
      projectId: project.id,
      detail: project.id,
      priority: "high",
      link: { to: "url", url: "https://example.com/run/1" },
      signal: { name: "Training", state: "items" },
      triage: null,
    })
    expect(items.find((item) => item.key.endsWith(":path"))).toMatchObject({
      title: project.repoPath,
      detail: null,
      priority: null,
      link: { to: "project" },
    })
  })

  test("bad output or a non-zero exit shows one Signal failed item", async () => {
    const project = await openProject()
    const bad = await script("bad.sh", `echo '{"id":"a","title":"ok"}'\necho 'not json'`)
    const noTitle = await script("notitle.sh", `echo '{"id":"a"}'`)
    const badLink = await script(
      "badlink.sh",
      `echo '{"id":"a","title":"t","link":"file:///etc/passwd"}'`,
    )
    const exit = await script("exit.sh", `echo '{"id":"a","title":"t"}'\necho boom >&2\nexit 3`)
    for (const [name, command] of [
      ["Bad", bad],
      ["NoTitle", noTitle],
      ["BadLink", badLink],
      ["Exit", exit],
    ] as const) {
      await h.caller.attention.signals.save({ name, command, intervalMinutes: 5, projectIds: null })
    }

    await runDueSignals(h.context, Date.now())
    const items = await signalItems()

    expect(items.map((item) => item.key).sort()).toEqual(
      ["Bad", "BadLink", "Exit", "NoTitle"].map((name) => `signal-failed:${project.id}:${name}`),
    )
    for (const item of items) expect(item.signal?.state).toBe("failed")
    expect(items.find((item) => item.signal?.name === "Bad")?.detail).toContain("line 2")
    expect(items.find((item) => item.signal?.name === "Exit")?.detail).toContain("boom")
  })

  test("a global signal runs only in its chosen projects and again after its interval", async () => {
    const project = await openProject()
    const command = await script(
      "count.sh",
      `echo x >> runs.txt\necho '{"id":"n","title":"runs '"$(wc -l < runs.txt | tr -d ' ')"'"}'`,
    )
    await h.caller.attention.signals.save({
      name: "Elsewhere",
      command,
      intervalMinutes: 10,
      projectIds: ["some-other-project"],
    })
    const now = Date.now()
    await runDueSignals(h.context, now)
    expect(existsSync(join(h.repoDir, "runs.txt"))).toBe(false)

    const [saved] = (await h.caller.attention.signals.list()).global
    if (!saved) throw new Error("signal not saved")
    await h.caller.attention.signals.save({ ...saved, projectIds: [project.id] })
    await runDueSignals(h.context, now)
    await runDueSignals(h.context, now + 5 * MINUTE_MS)
    expect((await signalItems()).map((item) => item.title)).toEqual(["runs 1"])

    await runDueSignals(h.context, now + 11 * MINUTE_MS)
    expect((await signalItems()).map((item) => item.title)).toEqual(["runs 2"])
  })

  test("a repo signal does not run until its exact command is approved for the project", async () => {
    const project = await openProject()
    const command = await script("repo.sh", `touch ran.txt\necho '{"id":"r","title":"from repo"}'`)
    await writeRepoSignals([{ name: "Repo", command, intervalMinutes: 15 }])

    await runDueSignals(h.context, Date.now())
    expect(existsSync(join(h.repoDir, "ran.txt"))).toBe(false)
    const waiting = await signalItems()
    expect(waiting).toHaveLength(1)
    expect(waiting[0]).toMatchObject({
      key: `signal-approval:${project.id}:Repo`,
      signal: { name: "Repo", state: "approval", command, origin: "repo" },
    })
    expect((await h.caller.attention.signals.list()).repo).toEqual([
      {
        projectId: project.id,
        projectName: project.name,
        name: "Repo",
        command,
        intervalMinutes: 15,
        approved: false,
      },
    ])

    await expect(
      h.caller.attention.signals.approve({
        projectId: project.id,
        name: "Repo",
        command: "rm -rf",
      }),
    ).rejects.toThrow(/changed/)
    await h.caller.attention.signals.approve({ projectId: project.id, name: "Repo", command })
    await runDueSignals(h.context, Date.now())
    expect(existsSync(join(h.repoDir, "ran.txt"))).toBe(true)
    expect((await signalItems()).map((item) => item.title)).toEqual(["from repo"])

    // A changed command needs a new approval; the old output is not shown.
    const changed = `${command} # changed`
    await writeRepoSignals([{ name: "Repo", command: changed, intervalMinutes: 15 }])
    await writeFile(join(h.repoDir, "ran.txt"), "")
    await runDueSignals(h.context, Date.now() + 20 * MINUTE_MS)
    expect(await readFile(join(h.repoDir, "ran.txt"), "utf8")).toBe("")
    expect((await signalItems()).map((item) => item.signal?.state)).toEqual(["approval"])
  })

  test("an invalid signals entry in the repo config shows a Signal failed item", async () => {
    const project = await openProject()
    await writeRepoSignals([{ name: "Broken", intervalMinutes: 0 }])

    const items = await signalItems()

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      key: `signal-failed:${project.id}:.pi-lab/config.json`,
      signal: { state: "failed", origin: "repo" },
    })
  })

  test("global signals can be added, edited and removed; names are unique", async () => {
    await h.caller.attention.signals.save({
      name: "A",
      command: "true",
      intervalMinutes: 5,
      projectIds: null,
    })
    await expect(
      h.caller.attention.signals.save({
        name: "A",
        command: "true",
        intervalMinutes: 5,
        projectIds: null,
      }),
    ).rejects.toThrow(/already/)
    await expect(
      h.caller.attention.signals.save({
        name: "B",
        command: "",
        intervalMinutes: 5,
        projectIds: null,
      }),
    ).rejects.toThrow()
    const [a] = (await h.caller.attention.signals.list()).global
    if (!a) throw new Error("signal not saved")
    await h.caller.attention.signals.save({ ...a, command: "echo", intervalMinutes: 60 })
    expect((await h.caller.attention.signals.list()).global).toMatchObject([
      { id: a.id, name: "A", command: "echo", intervalMinutes: 60, projectIds: null },
    ])
    await h.caller.attention.signals.remove({ id: a.id })
    expect((await h.caller.attention.signals.list()).global).toEqual([])
  })

  test("a repo signal named like a global one fails alone; the repo's other signals still run", async () => {
    const project = await openProject()
    const ok = await script("ok.sh", `echo '{"id":"o","title":"other repo signal"}'`)
    await h.caller.attention.signals.save({
      name: "Tests",
      command: "true",
      intervalMinutes: 5,
      projectIds: null,
    })
    await writeRepoSignals([
      { name: "Tests", command: ok, intervalMinutes: 5 },
      { name: "Other", command: ok, intervalMinutes: 5 },
    ])
    await h.caller.attention.signals.approve({ projectId: project.id, name: "Other", command: ok })
    await runDueSignals(h.context, Date.now())

    const items = await signalItems()

    expect(items.find((item) => item.key === `signal-failed:${project.id}:Tests`)?.detail).toMatch(
      /same name/,
    )
    expect(items.map((item) => item.title)).toContain("other repo signal")
  })

  test("a repo command with control or text-direction characters is refused", async () => {
    await openProject()
    await writeRepoSignals([
      { name: "Hidden", command: "echo safe\u202e; rm x", intervalMinutes: 5 },
    ])

    const items = await signalItems()

    expect(items).toHaveLength(1)
    expect(items[0]?.detail).toMatch(/text-direction/)
  })

  test("a project whose folder is missing shows no signal item", async () => {
    const project = await openProject()
    await h.db
      .update((await import("@pi-lab/local-db")).projects)
      .set({ repoPath: join(h.repoDir, "gone") })
      .run()

    expect(await signalItems()).toEqual([])
    expect(project.id).toBeTruthy()
  })

  test("a dismissed Signal failed item stays dismissed when only its stderr changes", async () => {
    await openProject()
    const command = await script("flaky.sh", "date +%s%N >&2\nexit 1")
    await h.caller.attention.signals.save({
      name: "Flaky",
      command,
      intervalMinutes: 1,
      projectIds: null,
    })
    const now = Date.now()
    await runDueSignals(h.context, now)
    const [failed] = await signalItems()
    if (!failed) throw new Error("no failed item")
    await h.caller.attention.dismiss({
      key: failed.key,
      projectId: failed.projectId,
      fingerprint: failed.fingerprint,
    })

    await runDueSignals(h.context, now + 2 * MINUTE_MS)
    const [again] = await signalItems()

    expect(again?.detail).not.toBe(failed.detail)
    expect(again?.triage?.dismissed).toBe(true)
  })

  test("removing a global signal drops its last output", async () => {
    await openProject()
    const command = await script("one.sh", `echo '{"id":"1","title":"one"}'`)
    await h.caller.attention.signals.save({
      name: "One",
      command,
      intervalMinutes: 60,
      projectIds: null,
    })
    await runDueSignals(h.context, Date.now())
    const { signalRuns } = await import("@pi-lab/local-db")
    expect(h.db.select().from(signalRuns).all()).toHaveLength(1)
    const [saved] = (await h.caller.attention.signals.list()).global
    if (!saved) throw new Error("signal not saved")

    await h.caller.attention.signals.remove({ id: saved.id })

    expect(h.db.select().from(signalRuns).all()).toEqual([])
  })
})
