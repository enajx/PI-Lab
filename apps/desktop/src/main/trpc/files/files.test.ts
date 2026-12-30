// Integration tests for the files router: createCaller over a
// temp SQLite DB with real migrations + a real temp git repo. They prove the
// read/write round-trip inside a workspace's working dir and that a path
// escaping that dir (`../outside`) is rejected. Plus a pure unit on the jailing
// helper so the guard's edge cases don't need disk.
import { mkdir, readFile, realpath, rm, stat, symlink, truncate, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { agentSessions } from "@pi-lab/local-db"
import * as workspaceFs from "@pi-lab/workspace-fs"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { createHarness, type Harness, makeRepo } from "../testHarness"
import { resolveInsideDir } from "./files"

let h: Harness
let projectId: string
const revealPath = vi.fn()

beforeEach(async () => {
  revealPath.mockReset()
  h = await createHarness(undefined, { revealPath })
  const project = await h.caller.projects.open({ path: h.repoDir })
  projectId = project.id
})

afterEach(async () => {
  vi.restoreAllMocks()
  await h.dispose()
})

/** Create a worktree workspace and return its id + on-disk working dir. */
async function makeWorkspace(): Promise<{ id: string; dir: string }> {
  const { workspace, worktree } = await h.caller.workspaces.create({
    projectId,
    kind: "worktree",
    name: "Docs",
    branch: "feature/docs",
  })
  return { id: workspace.id, dir: worktree?.path ?? "" }
}

describe("files.read / files.write round-trip", () => {
  test("write then read returns the same content from inside the working dir", async () => {
    const ws = await makeWorkspace()

    const written = await h.caller.files.write({
      expected: null,
      workspaceId: ws.id,
      relPath: "RESEARCH.md",
      content: "# Research\n\nfindings\n",
    })
    expect(written).toMatchObject({ status: "saved" })
    expect(written.status === "saved" && written.bytes).toBeGreaterThan(0)

    const result = await h.caller.files.read({ workspaceId: ws.id, relPath: "RESEARCH.md" })
    expect(result.exists).toBe(true)
    expect("content" in result ? result.content : undefined).toBe("# Research\n\nfindings\n")

    // The file really landed on disk inside the worktree, not elsewhere.
    expect(await readFile(join(ws.dir, "RESEARCH.md"), "utf8")).toBe("# Research\n\nfindings\n")
  })

  test("write creates missing parent directories", async () => {
    const ws = await makeWorkspace()
    await h.caller.files.write({
      expected: null,
      workspaceId: ws.id,
      relPath: "notes/deep/todo.md",
      content: "- [ ] task\n",
    })
    const result = await h.caller.files.read({ workspaceId: ws.id, relPath: "notes/deep/todo.md" })
    expect("content" in result ? result.content : undefined).toBe("- [ ] task\n")
  })

  test("reading a file that already exists on disk works", async () => {
    const ws = await makeWorkspace()
    await writeFile(join(ws.dir, "TODO.md"), "- [x] done\n")
    const result = await h.caller.files.read({ workspaceId: ws.id, relPath: "TODO.md" })
    expect(result.exists).toBe(true)
    expect("content" in result ? result.content : undefined).toBe("- [x] done\n")
  })

  test("reading a missing file yields exists:false, not an error", async () => {
    const ws = await makeWorkspace()
    const result = await h.caller.files.read({ workspaceId: ws.id, relPath: "RESEARCH.md" })
    expect(result.exists).toBe(false)
    expect("content" in result ? result.content : undefined).toBe("")
  })
})

describe("files path-traversal guard", () => {
  test("a relative path escaping the working dir is rejected (read)", async () => {
    const ws = await makeWorkspace()
    // Plant a secret one level above the worktree so a successful escape would
    // be observable; the guard must reject before any read happens.
    await mkdir(join(ws.dir, ".."), { recursive: true })
    await writeFile(join(ws.dir, "..", "outside.txt"), "secret\n")

    await expect(
      h.caller.files.read({ workspaceId: ws.id, relPath: "../outside.txt" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
  })

  test("a relative path escaping the working dir is rejected (write)", async () => {
    const ws = await makeWorkspace()
    await expect(
      h.caller.files.write({
        expected: null,
        workspaceId: ws.id,
        relPath: "../escape.txt",
        content: "nope",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
  })

  test("an absolute path is rejected", async () => {
    const ws = await makeWorkspace()
    await expect(
      h.caller.files.read({ workspaceId: ws.id, relPath: "/etc/hosts" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
  })

  test("an unknown workspace id is NOT_FOUND", async () => {
    await expect(
      h.caller.files.read({ workspaceId: "ghost", relPath: "RESEARCH.md" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
  })
})

describe("resolveInsideDir (pure)", () => {
  const base = "/work/repo"

  test("resolves a simple relative path under the base", () => {
    expect(resolveInsideDir(base, "RESEARCH.md")).toBe("/work/repo/RESEARCH.md")
  })

  test("resolves a nested relative path", () => {
    expect(resolveInsideDir(base, "a/b/c.md")).toBe("/work/repo/a/b/c.md")
  })

  test("collapses interior .. that stays inside", () => {
    expect(resolveInsideDir(base, "a/../RESEARCH.md")).toBe("/work/repo/RESEARCH.md")
  })

  test("rejects a leading .. escape", () => {
    expect(() => resolveInsideDir(base, "../outside")).toThrow(/escapes/)
  })

  test("rejects deep .. escapes", () => {
    expect(() => resolveInsideDir(base, "a/../../outside")).toThrow(/escapes/)
  })

  test("rejects an absolute path", () => {
    expect(() => resolveInsideDir(base, "/etc/passwd")).toThrow(/relative/)
  })
})

test("read and post-write verification return text with its own disk fingerprint", async () => {
  const ws = await makeWorkspace()
  const content = "paired UTF-8 text: π\n"
  const written = await h.caller.files.write({
    expected: null,
    workspaceId: ws.id,
    relPath: "paired.txt",
    content,
  })
  const actual = await stat(join(ws.dir, "paired.txt"))
  expect(written).toMatchObject({
    bytes: Buffer.byteLength(content),
    baseline: { mtimeMs: actual.mtimeMs, size: actual.size },
    matchesWrittenContent: true,
  })
  const read = await h.caller.files.read({ workspaceId: ws.id, relPath: "paired.txt" })
  expect(read).toMatchObject({ content, baseline: { mtimeMs: actual.mtimeMs, size: actual.size } })
})

test("post-write verification reports a real external replacement (injected timing)", async () => {
  const ws = await makeWorkspace()
  const write = workspaceFs.writeTextFile
  vi.spyOn(workspaceFs, "writeTextFile").mockImplementationOnce(async (path, content) => {
    await write(path, content)
    await writeFile(path, "external replacement")
  })
  const result = await h.caller.files.write({
    expected: null,
    workspaceId: ws.id,
    relPath: "paired.txt",
    content: "local",
  })
  expect(result).toMatchObject({ status: "saved", matchesWrittenContent: false })
  const current = await stat(join(ws.dir, "paired.txt"))
  expect(result.baseline).toEqual({ exists: true, mtimeMs: current.mtimeMs, size: current.size })
  expect(await readFile(join(ws.dir, "paired.txt"), "utf8")).toBe("external replacement")
})

test("bounded router reads reject oversize/binary contents and still verify saves above 10 MB", async () => {
  const ws = await makeWorkspace()
  const content = `${"x".repeat(10_000_000)}😀`
  const written = await h.caller.files.write({
    expected: null,
    workspaceId: ws.id,
    relPath: "large.txt",
    content,
  })
  expect(written).toMatchObject({ status: "saved", matchesWrittenContent: true })
  expect(written).not.toHaveProperty("content")
  expect(written.baseline.size).toBe(10_000_004)
  const read = await h.caller.files.read({ workspaceId: ws.id, relPath: "large.txt" })
  expect(read).toMatchObject({ status: "oversized", size: 10_000_004 })
  expect(read).not.toHaveProperty("content")
  await writeFile(join(ws.dir, "binary.txt"), Buffer.from([0xff, 65]))
  const binary = await h.caller.files.read({ workspaceId: ws.id, relPath: "binary.txt" })
  expect(binary).toMatchObject({ status: "binary", size: 2 })
  expect(binary).not.toHaveProperty("content")
})

test("Reveal in Finder passes jailed real files to the adapter and rejects symlink escapes", async () => {
  const ws = await makeWorkspace()
  await writeFile(join(ws.dir, "local.txt"), "local")
  const reveal = revealPath
  await h.caller.files.reveal({ workspaceId: ws.id, relPath: "local.txt" })
  expect(reveal).toHaveBeenCalledWith(await realpath(join(ws.dir, "local.txt")))
  await expect(
    h.caller.files.reveal({ workspaceId: ws.id, relPath: "../outside" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" })
  await writeFile(join(h.repoDir, "outside.txt"), "outside")
  await symlink(join(h.repoDir, "outside.txt"), join(ws.dir, "escape.txt"))
  await expect(
    h.caller.files.reveal({ workspaceId: ws.id, relPath: "escape.txt" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" })
  expect(reveal).toHaveBeenCalledTimes(1)
})

test("Reveal in Finder on a project passes its folder, and says when it is gone", async () => {
  await h.caller.files.revealProject({ projectId })
  expect(revealPath).toHaveBeenCalledWith(await realpath(h.repoDir))
  await rm(h.repoDir, { recursive: true, force: true })
  await expect(h.caller.files.revealProject({ projectId })).rejects.toMatchObject({
    code: "NOT_FOUND",
  })
  expect(revealPath).toHaveBeenCalledTimes(1)
})

test("save checks the opened version: a file changed since it was opened is a conflict and stays on disk", async () => {
  const ws = await makeWorkspace()
  const path = join(ws.dir, "notes.md")
  await writeFile(path, "opened text\n")
  const opened = await h.caller.files.read({ workspaceId: ws.id, relPath: "notes.md" })
  if (opened.status !== "text") throw new Error("expected text")

  // An agent edits the file after it was opened.
  await writeFile(path, "agent edit, longer than before\n")
  const conflict = await h.caller.files.write({
    workspaceId: ws.id,
    relPath: "notes.md",
    content: "my unsaved text\n",
    expected: opened.baseline,
  })
  const current = await stat(path)
  expect(conflict).toEqual({
    status: "conflict",
    baseline: { exists: true, mtimeMs: current.mtimeMs, size: current.size },
  })
  expect(await readFile(path, "utf8")).toBe("agent edit, longer than before\n")

  // Against the version on disk now (or with no check: Overwrite) the save goes through.
  const saved = await h.caller.files.write({
    workspaceId: ws.id,
    relPath: "notes.md",
    content: "my unsaved text\n",
    expected: conflict.baseline,
  })
  expect(saved).toMatchObject({ status: "saved", matchesWrittenContent: true })
  expect(await readFile(path, "utf8")).toBe("my unsaved text\n")
})

describe("project artefacts", () => {
  test("includes distinct worktree outputs while keeping legacy paths workspace-relative", async () => {
    const main = await h.caller.workspaces.ensureMain({ projectId })
    const ws = await makeWorkspace()
    for (const dir of [h.repoDir, ws.dir]) {
      await writeFile(join(dir, "same.pdf"), "same")
      await writeFile(join(dir, "new.png"), dir === h.repoDir ? "aaa" : "bbb")
    }
    await writeFile(join(ws.dir, "plot.svg"), "<svg/>")
    const unrelated = await h.caller.projects.open({ path: await makeRepo(h.dataDir) })
    const other = await h.caller.workspaces.create({
      projectId: unrelated.id,
      kind: "worktree",
      name: "Other",
      branch: "feature/other",
    })
    await writeFile(join(other.worktree?.path ?? unrelated.repoPath, "private.svg"), "<svg/>")
    const result = await h.caller.files.artefacts({ workspaceId: main.id })
    expect(result.paths.sort()).toEqual(["new.png", "same.pdf"])
    expect(result.entries).toHaveLength(4)
    expect(result.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ workspaceId: main.id, relPath: "same.pdf", worktree: null }),
        expect.objectContaining({ workspaceId: main.id, relPath: "new.png" }),
        expect.objectContaining({ workspaceId: ws.id, relPath: "new.png" }),
        expect.objectContaining({
          workspaceId: ws.id,
          relPath: "plot.svg",
          worktree: "Docs",
          size: 6,
        }),
      ]),
    )
    const timestamps = result.entries.map((item) => item.mtimeMs)
    expect(timestamps).toEqual([...timestamps].sort((a, b) => b - a))
    await writeFile(join(ws.dir, "same.pdf"), "diff")
    const refreshed = await h.caller.files.artefacts({ workspaceId: main.id })
    expect(refreshed.entries.filter((item) => item.relPath === "same.pdf")).toHaveLength(2)
    for (const dir of [h.repoDir, ws.dir]) {
      const video = join(dir, "large.mp4")
      await writeFile(video, "")
      await truncate(video, 13 * 1024 * 1024)
    }
    const videos = await h.caller.files.artefacts({ workspaceId: main.id })
    expect(videos.entries.filter((item) => item.relPath === "large.mp4")).toHaveLength(2)
  })

  test("lists HTML pages", async () => {
    const main = await h.caller.workspaces.ensureMain({ projectId })
    await writeFile(join(h.repoDir, "page.html"), "<h1>Page</h1>")
    await writeFile(join(h.repoDir, "old.HTM"), "<h1>Old</h1>")
    const result = await h.caller.files.artefacts({ workspaceId: main.id })
    expect(result.paths.sort()).toEqual(["old.HTM", "page.html"])
  })

  test("resolves local Markdown and gallery images within the session checkout", async () => {
    const ws = await makeWorkspace()
    const relPath = "plot 1.svg"
    const absolute = join(ws.dir, relPath)
    await writeFile(absolute, "<svg/>")
    await writeFile(join(h.repoDir, relPath), "<svg>main</svg>")
    h.db
      .insert(agentSessions)
      .values([
        { sessionId: "other", projectId, workspaceId: ws.id, agentId: "codex" },
        { sessionId: "legacy", projectId, agentId: "codex" },
      ])
      .run()
    const expected = {
      workspaceId: ws.id,
      relPath,
      dataUrl: `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`,
    }
    expect(await h.caller.files.artefactImage({ workspaceId: ws.id, relPath })).toEqual(expected)
    for (const src of [
      "./plot%201.svg?raw#plot",
      absolute,
      process.platform === "darwin" ? absolute.replace(/^\/private\//, "/") : absolute,
      pathToFileURL(absolute).href,
    ]) {
      expect(await h.caller.files.artefactImage({ sessionId: "other", projectId, src })).toEqual(
        expected,
      )
    }
    const result = await h.caller.files.artefactImage({
      sessionId: "legacy",
      projectId,
      src: relPath,
    })
    expect(result.dataUrl).toContain(Buffer.from("<svg>main</svg>").toString("base64"))
    expect(result.workspaceId).toEqual((await h.caller.workspaces.ensureMain({ projectId })).id)
  })

  test("rejects foreign sessions, symlink escapes, non-images and oversized files", async () => {
    const ws = await makeWorkspace()
    h.db
      .insert(agentSessions)
      .values({ sessionId: "test", projectId, workspaceId: ws.id, agentId: "codex" })
      .run()
    const outside = join(h.repoDir, "secret.png")
    await writeFile(outside, "secret")
    await symlink(outside, join(ws.dir, "link.png"))
    await writeFile(join(ws.dir, "note.txt"), "text")
    await writeFile(join(ws.dir, "big.png"), "")
    await truncate(join(ws.dir, "big.png"), 32 * 1024 * 1024)
    await writeFile(join(ws.dir, "ok.png"), "ok")
    for (const [src, code] of [
      [outside, "FORBIDDEN"],
      [pathToFileURL(outside).href, "FORBIDDEN"],
      ["link.png", "FORBIDDEN"],
      ["note.txt", "BAD_REQUEST"],
      ["big.png", "PAYLOAD_TOO_LARGE"],
      ["https://example.org/a.png", "BAD_REQUEST"],
    ] as const) {
      await expect(
        h.caller.files.artefactImage({ sessionId: "test", projectId, src }),
      ).rejects.toMatchObject({ code })
    }
    await expect(
      h.caller.files.artefactImage({ sessionId: "test", projectId: "wrong", src: "ok.png" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
  })
})
