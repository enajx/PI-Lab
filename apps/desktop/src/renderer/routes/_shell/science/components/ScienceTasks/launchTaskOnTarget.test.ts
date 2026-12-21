import { expect, test, vi } from "vitest"
import type { PiLabTrpcClient } from "../../../../../trpc/client"
import { launchTaskOnTarget } from "./launchTaskOnTarget"
import type { TaskRecord } from "./TasksWorkspace"

test("Tasks on another machine mark and start the target task and restore it on launch failure (mock clients)", async () => {
  const source = {
    projectId: "source",
    id: "item",
    title: "Test",
    relPath: "TODO.md",
    revision: "one",
    details: "",
    status: "planned",
    review: "changes",
  } as TaskRecord
  const copy = { ...source, projectId: "target", revision: "two" }
  const update = vi.fn().mockResolvedValue({ task: { ...copy, revision: "three" } })
  const start = vi.fn().mockRejectedValue(new Error("Start failed"))
  const client = {
    science: {
      tasks: {
        list: {
          query: async () => ({
            tasks: [source, copy],
            sources: [
              {
                projectId: "target",
                relPath: "TODO.md",
                path: "/other/TODO.md",
              },
            ],
          }),
        },
        update: { mutate: update },
      },
    },
    sessions: { start: { mutate: start } },
  } as unknown as PiLabTrpcClient
  const target = {
    projectId: "target",
    machineId: "other",
  }
  const choice = {
    model: null,
    effort: null,
    permissionMode: "full",
    sandbox: null,
    approvalPolicy: null,
    branch: null,
  }
  await expect(
    launchTaskOnTarget(client, target, source, "codex", "worktree", choice, null),
  ).rejects.toThrow("Start failed")
  expect(update).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      projectId: "target",
      expectedRevision: "two",
      status: "wip",
      review: null,
    }),
  )
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId: "target",
      prompt: expect.stringContaining("/other/TODO.md"),
    }),
  )
  expect(update).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      projectId: "target",
      expectedRevision: "three",
      status: "planned",
      review: "changes",
    }),
  )
})
