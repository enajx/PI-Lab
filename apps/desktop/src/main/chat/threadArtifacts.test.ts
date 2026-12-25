import { expect, test } from "vitest"
import { threadArtifactWrites } from "./threadArtifacts"

test("attributes successful artifact writes only to the transcript that made them", () => {
  const root = [
    { type: "tool-call", id: "1", at: 1, name: "Write", input: { file_path: "/project/root.png" } },
    { type: "tool-result", id: "1", at: 2, text: "saved", failed: false },
    { type: "tool-call", id: "2", at: 3, name: "Agent", input: {} },
    {
      type: "tool-result",
      id: "2",
      at: 4,
      text: "Child generated /project/child.png",
      failed: false,
    },
  ] as const
  const child = [
    {
      type: "tool-call",
      id: "1",
      at: 5,
      name: "Write",
      input: { file_path: "/project/child.png" },
    },
    { type: "tool-result", id: "1", at: 6, text: "saved", failed: false },
    {
      type: "tool-call",
      id: "2",
      at: 7,
      name: "Write",
      input: { file_path: "/project/failed.png" },
    },
    { type: "tool-result", id: "2", at: 8, text: "failed", failed: true },
    {
      type: "tool-call",
      id: "3",
      at: 9,
      name: "Write",
      input: { file_path: "/project/pending.png" },
    },
    {
      type: "tool-call",
      id: "4",
      at: 10,
      name: "Write",
      input: { file_path: "/neighbor/private.png" },
    },
    { type: "tool-result", id: "4", at: 11, text: "saved", failed: false },
    {
      type: "tool-call",
      id: "5",
      at: 12,
      name: "apply_patch",
      input: "*** Begin Patch\n*** Add File: results/report.md\n+Results\n*** End Patch",
    },
    { type: "tool-result", id: "5", at: 13, text: "Success", failed: false },
  ] as const
  expect(threadArtifactWrites(root, "/project")).toEqual([
    { relPath: "root.png", at: 2, kind: "image" },
  ])
  expect(threadArtifactWrites(child, "/project")).toEqual([
    { relPath: "results/report.md", at: 13, kind: "markdown" },
    { relPath: "child.png", at: 6, kind: "image" },
  ])
})

test("only added paths count in a completed structured file change", () => {
  expect(
    threadArtifactWrites(
      [
        {
          type: "tool-call",
          id: "patch",
          at: 1,
          name: "fileChange",
          input: [
            { path: "results/figure.png", kind: { type: "add" } },
            { path: "results/old.png", kind: { type: "delete" } },
            { path: "results/edited.png", kind: { type: "update" } },
          ],
        },
        { type: "tool-result", id: "patch", at: 2, text: "completed", failed: false },
      ],
      "/project",
    ),
  ).toEqual([{ relPath: "results/figure.png", kind: "image", at: 2 }])
})
