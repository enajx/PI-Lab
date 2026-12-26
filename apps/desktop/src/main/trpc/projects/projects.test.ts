// Integration tests for the projects router via createCallerFactory over a temp
// SQLite DB with real migrations and a real temp git repo.
import { execFile } from "node:child_process"
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { promisify } from "node:util"
import { automationRuns, automations, projects } from "@pi-lab/local-db"
import { TRPCError } from "@trpc/server"
import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { isGitRepo } from "../../git"
import { withAgentLaunchGuard } from "../agentLaunchGuard"
import { createHarness, type Harness, LONG_FAKE_AGENT } from "../testHarness"

const execFileAsync = promisify(execFile)

/**
 * A self-contained git identity for `createFromTemplate`'s seed commit so the
 * suite is hermetic — it never reads (or needs) a global `git config user.*`,
 * which CI does not set.
 */
const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: "PI Lab Test",
  GIT_AUTHOR_EMAIL: "test@pi-lab.local",
  GIT_COMMITTER_NAME: "PI Lab Test",
  GIT_COMMITTER_EMAIL: "test@pi-lab.local",
}

/**
 * Build a throwaway source repo with one commit and return its canonical path, to
 * clone from. `name` controls the repo's directory basename (so a test can give it
 * a conventional `.git` suffix); it lands inside a fresh temp parent.
 */
async function makeSourceRepo(name = "source"): Promise<string> {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "pi-lab-src-")))
  const dir = join(parent, name)
  await execFileAsync("git", ["init", "-b", "main", dir])
  const run = (args: string[]) => execFileAsync("git", ["-C", dir, ...args])
  await run(["config", "user.email", "test@pi-lab.local"])
  await run(["config", "user.name", "PI Lab Test"])
  await writeFile(join(dir, "README.md"), "# source\n")
  await run(["add", "."])
  await run(["commit", "-m", "initial"])
  return dir
}

/**
 * Build a throwaway template directory to copy from: a couple of files, a nested
 * subdir, a symlink (CLAUDE.md -> AGENTS.md, to prove symlinks survive verbatim),
 * plus a `.DS_Store` and a fake `.git/` that `createFromTemplate` must skip.
 * Returns its canonical path.
 */
async function makeTemplate(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "pi-lab-tpl-src-")))
  await writeFile(join(dir, "README.md"), "# template\n")
  await writeFile(join(dir, ".gitignore"), ".DS_Store\n")
  await writeFile(join(dir, "AGENTS.md"), "# agents\n")
  await symlink("AGENTS.md", join(dir, "CLAUDE.md"))
  await mkdir(join(dir, "docs"))
  await writeFile(join(dir, "docs", "guide.md"), "# guide\n")
  await writeFile(join(dir, ".DS_Store"), "junk")
  await mkdir(join(dir, ".git"))
  await writeFile(join(dir, ".git", "MARKER"), "must not be copied")
  return dir
}

/** Whether `path` exists on disk — to assert excluded entries are absent. */
async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

let h: Harness

beforeEach(async () => {
  h = await createHarness()
  Object.assign(process.env, GIT_IDENTITY)
})

afterEach(async () => {
  for (const key of Object.keys(GIT_IDENTITY)) delete process.env[key]
  await h.dispose()
})

describe("projects.add", () => {
  test("adds a new folder, and refuses a folder that is already a project without changing it", async () => {
    const path = join(h.repoDir, "already-here")
    await mkdir(path)
    const details = {
      name: "already-here",
      typeId: "general" as const,
      deadline: null,
      agentId: null,
    }
    const added = await h.caller.projects.add({ path, details })
    const before = (await h.caller.projects.list()).find((project) => project.id === added.id)
    await expect(h.caller.projects.add({ path, details })).rejects.toThrow(
      '"already-here" is already in PI Lab.',
    )
    const after = (await h.caller.projects.list()).find((project) => project.id === added.id)
    expect(after).toEqual(before)
    expect(await h.caller.projects.list()).toHaveLength(1)
  })

  test("a hidden project says so, and how to bring it back", async () => {
    const path = join(h.repoDir, "hidden-one")
    await mkdir(path)
    const details = {
      name: "hidden-one",
      typeId: "general" as const,
      deadline: null,
      agentId: null,
    }
    const added = await h.caller.projects.add({ path, details })
    await h.caller.projects.setArchived({ id: added.id, archived: true })
    await expect(h.caller.projects.add({ path, details })).rejects.toThrow(
      '"hidden-one" is already in PI Lab, hidden. Use Show hidden on the Projects Dashboard to restore it.',
    )
  })
})

describe("projects.open", () => {
  test("selected sibling folders in one Git repo remain distinct projects and reopen without changing details", async () => {
    const names = ["paper-latex", "python-research", "cpp-research"] as const
    const opened = []
    for (const name of names) {
      const path = join(h.repoDir, name)
      await mkdir(path)
      opened.push(
        await h.caller.projects.open({
          path,
          details: { name, typeId: "general", deadline: null, agentId: null },
        }),
      )
    }
    expect(new Set(opened.map((project) => project.id)).size).toBe(3)
    expect(opened.map((project) => project.repoPath)).toEqual(
      names.map((name) => join(h.repoDir, name)),
    )
    expect((await h.caller.projects.list()).map((project) => project.name).sort()).toEqual(
      [...names].sort(),
    )
    const first = opened[0]
    if (!first) throw new Error("No project created")
    await h.caller.projects.updateDetails({
      id: first.id,
      details: { name: "My paper", typeId: "manuscript", deadline: "2027-01-02", agentId: null },
    })
    const reopened = await h.caller.projects.open({
      path: join(h.repoDir, names[0]),
      details: { name: names[0], typeId: "general", deadline: null, agentId: null },
    })
    expect(reopened.id).toBe(first.id)
    expect(reopened.name).toBe("My paper")
    expect(reopened.typeId).toBe("manuscript")
    expect(reopened.metadata?.deadline).toBe("2027-01-02")
    expect(await h.caller.projects.list()).toHaveLength(3)
  })

  test.each([
    { files: ["RESEARCH.md"], expected: "research" },
    { files: ["PROJECT.md"], expected: "software" },
    { files: ["PAPER.md"], expected: "manuscript" },
    { files: ["RESEARCH.md", "PROJECT.md"], expected: "general" },
    { files: [], expected: "general" },
  ])("detects an existing folder type from only one root marker: $files", async ({
    files,
    expected,
  }) => {
    const plain = await mkdtemp(join(tmpdir(), "pi-lab-type-marker-"))
    for (const file of files) await writeFile(join(plain, file), `# ${file}\n`)

    const project = await h.caller.projects.open({ path: plain })

    expect(project.typeId).toBe(expected)
  })

  test("ignores a root marker symlink and preserves an explicit type", async () => {
    const plain = await mkdtemp(join(tmpdir(), "pi-lab-type-marker-"))
    const outside = await mkdtemp(join(tmpdir(), "pi-lab-type-outside-"))
    await writeFile(join(outside, "RESEARCH.md"), "# Outside\n")
    await symlink(join(outside, "RESEARCH.md"), join(plain, "RESEARCH.md"))

    const opened = await h.caller.projects.open({ path: plain })
    expect(opened.typeId).toBe("general")
    await h.caller.projects.setType({ id: opened.id, typeId: "manuscript" })
    await writeFile(join(plain, "PROJECT.md"), "# Software\n")
    expect((await h.caller.projects.open({ path: plain })).typeId).toBe("manuscript")
  })

  test("preserves a saved unselected type when reopened", async () => {
    const plain = await mkdtemp(join(tmpdir(), "pi-lab-type-legacy-"))
    const opened = await h.caller.projects.open({ path: plain })
    h.db.update(projects).set({ typeId: "general" }).where(eq(projects.id, opened.id)).run()
    await writeFile(join(plain, "RESEARCH.md"), "# Existing research\n")

    expect((await h.caller.projects.open({ path: plain })).typeId).toBe("general")
  })

  test("treats an obsolete custom type as unselected when reopened", async () => {
    const plain = await mkdtemp(join(tmpdir(), "pi-lab-type-obsolete-"))
    const opened = await h.caller.projects.open({ path: plain })
    h.db.update(projects).set({ typeId: "custom-old" }).where(eq(projects.id, opened.id)).run()
    await writeFile(join(plain, "PROJECT.md"), "# Existing software\n")

    expect((await h.caller.projects.open({ path: plain })).typeId).toBe("software")
  })

  test("opening a git repo stores name + default branch", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    expect(project.name).toBe("repo")
    expect(project.defaultBranch).toBe("main")
    expect(project.repoPath).toBe(h.repoDir)
  })

  test("opens a non-Git folder as a project and reports Git capabilities separately", async () => {
    const plain = await mkdtemp(join(tmpdir(), "pi-lab-plain-"))
    await writeFile(join(plain, "notes.md"), "# Plain folder\n")

    const project = await h.caller.projects.open({ path: plain })

    expect(project.repoPath).toBe(await realpath(plain))
    expect(project.name).toBe(basename(plain))
    expect(project.defaultBranch).toBeNull()
    expect(await h.caller.projects.capabilities({ id: project.id })).toEqual({ git: false })
    expect(await readFile(join(project.repoPath, "notes.md"), "utf8")).toBe("# Plain folder\n")
  })

  test("gitState reports the checked-out branch and whether the working tree is dirty", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    expect(await h.caller.projects.gitState({ id: project.id })).toEqual({
      branch: "main",
      dirty: false,
    })
    await execFileAsync("git", ["-C", h.repoDir, "checkout", "-b", "feature/x"])
    await writeFile(join(h.repoDir, "new-file.txt"), "changed\n")
    expect(await h.caller.projects.gitState({ id: project.id })).toEqual({
      branch: "feature/x",
      dirty: true,
    })
    const plain = await mkdtemp(join(tmpdir(), "pi-lab-plain-"))
    const plainProject = await h.caller.projects.open({ path: plain })
    expect(await h.caller.projects.gitState({ id: plainProject.id })).toBeNull()
  })

  test("initializes Git explicitly, preserves existing files, and immediately supports worktrees", async () => {
    const plain = await mkdtemp(join(tmpdir(), "pi-lab-plain-"))
    await writeFile(join(plain, "notes.md"), "# Existing notes\n")
    const project = await h.caller.projects.open({ path: plain })

    const initialized = await h.caller.projects.initializeGit({ id: project.id })

    expect(initialized.defaultBranch).toBe("main")
    expect(await isGitRepo(project.repoPath)).toBe(true)
    expect(await h.caller.projects.capabilities({ id: project.id })).toEqual({ git: true })
    expect(await readFile(join(plain, "notes.md"), "utf8")).toBe("# Existing notes\n")
    const { stdout: status } = await execFileAsync("git", ["-C", plain, "status", "--porcelain"])
    expect(status.trim()).toBe("?? notes.md")

    const created = await h.caller.workspaces.create({
      projectId: project.id,
      kind: "worktree",
      name: "first-worktree",
    })
    expect(created.workspace.kind).toBe("worktree")
    expect(created.worktree).not.toBeNull()
    await h.caller.workspaces.remove({ id: created.workspace.id })
  })

  test("re-opening the same repo updates rather than duplicates", async () => {
    const first = await h.caller.projects.open({ path: h.repoDir })
    const again = await h.caller.projects.open({ path: h.repoDir })
    expect(again.id).toBe(first.id)
    const all = await h.caller.projects.list()
    expect(all).toHaveLength(1)
  })
})

describe("project Markdown selections", () => {
  test("discovers the main document by priority and creates from its project template", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    const workspace = await h.caller.workspaces.ensureMain({ projectId: project.id })
    const input = { workspaceId: workspace.id }
    await rename(join(h.repoDir, "README.md"), join(h.repoDir, "notes.md"))
    expect(await h.caller.projects.getMainDocument(input)).toBeNull()

    const template = Buffer.from("# Custom research\r\n")
    await mkdir(join(h.dataDir, "template"), { recursive: true })
    await writeFile(join(h.dataDir, "template", "RESEARCH.md"), template)
    await h.caller.projects.createMainDocument({ ...input, filename: "RESEARCH.md" })
    expect(await readFile(join(h.repoDir, "RESEARCH.md"))).toEqual(template)

    await writeFile(join(h.repoDir, "pRoJeCt.MD"), "# Project\n")
    await writeFile(join(h.repoDir, "README.md"), "# Readme\n")
    expect(await h.caller.projects.getMainDocument(input)).toBe("RESEARCH.md")
    await rename(join(h.repoDir, "RESEARCH.md"), join(h.repoDir, "research-notes.md"))
    expect(await h.caller.projects.getMainDocument(input)).toBe("pRoJeCt.MD")
    await h.caller.projects.setDocumentPath({ id: project.id, kind: "main", relPath: "README.md" })
    expect(await h.caller.projects.getMainDocument(input)).toBe("README.md")
    await expect(
      h.caller.projects.createMainDocument({ ...input, filename: "PROJECT.md" }),
    ).rejects.toMatchObject({ code: "CONFLICT" })
  })

  test("creates an empty TODO.md when no custom template exists", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    const result = await h.caller.projects.createTaskFile({ id: project.id })
    expect(result.taskRelPath).toBe("TODO.md")
    expect(await readFile(join(h.repoDir, "TODO.md"), "utf8")).toBe("")
  })

  test("creates TODO.md from the editable template without replacing an existing file", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    await mkdir(join(h.dataDir, "template"), { recursive: true })
    await writeFile(join(h.dataDir, "template", "TODO.md"), "# Custom template\n")

    const result = await h.caller.projects.createTaskFile({ id: project.id })

    expect(result.taskRelPath).toBe("TODO.md")
    expect(await readFile(join(h.repoDir, "TODO.md"), "utf8")).toBe("# Custom template\n")
    await expect(h.caller.projects.createTaskFile({ id: project.id })).rejects.toMatchObject({
      code: "CONFLICT",
    })
    expect(await readFile(join(h.repoDir, "TODO.md"), "utf8")).toBe("# Custom template\n")
  })

  test("does not create TODO.md beside an existing plural TODO file", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    await writeFile(join(h.repoDir, "ToDoS.Md"), "# Existing tasks\n")

    await expect(h.caller.projects.createTaskFile({ id: project.id })).rejects.toMatchObject({
      code: "CONFLICT",
    })
    await expect(readFile(join(h.repoDir, "TODO.md"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    })
    expect(await readFile(join(h.repoDir, "ToDoS.Md"), "utf8")).toBe("# Existing tasks\n")
  })

  test("opens a linked default task source and refuses a duplicate", async () => {
    const target = join(h.dataDir, "Shared.md")
    await writeFile(target, "- [ ] Shared task\n")
    await symlink(target, join(h.repoDir, "ToDoS.Md"))
    const project = await h.caller.projects.open({ path: h.repoDir })
    expect(project.taskRelPath).toBe("ToDoS.Md")
    const listing = await h.caller.science.tasks.list()
    expect(listing.tasks.map((task) => task.title)).toEqual(["Shared task"])
    await expect(h.caller.projects.canCreateTaskFile({ id: project.id })).resolves.toBe(false)
    await expect(h.caller.projects.createTaskFile({ id: project.id })).rejects.toMatchObject({
      code: "CONFLICT",
    })
    expect(await readFile(target, "utf8")).toBe("- [ ] Shared task\n")
  })

  test("does not read a non-Markdown link target or offer a second default file", async () => {
    const target = join(h.dataDir, "Other.txt")
    await writeFile(target, "- [ ] Unrelated\n")
    await symlink(target, join(h.repoDir, "TODOs.md"))
    const project = await h.caller.projects.open({ path: h.repoDir })
    const listing = await h.caller.science.tasks.list()
    expect(listing.sources[0]?.state).toBe("error")
    expect(listing.tasks).toEqual([])
    await expect(h.caller.projects.canCreateTaskFile({ id: project.id })).resolves.toBe(false)
  })

  test("remembers one clear root TODO file when a project is opened", async () => {
    await writeFile(join(h.repoDir, "Tasks-TODO.md"), "# Tasks\n")

    const project = await h.caller.projects.open({ path: h.repoDir })

    expect(project.taskRelPath).toBe("Tasks-TODO.md")
    expect((await h.caller.projects.get({ id: project.id })).taskRelPath).toBe("Tasks-TODO.md")
  })

  test("remembers a nested task file and main readme across project reads", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    await mkdir(join(h.repoDir, "notes"))
    await writeFile(join(h.repoDir, "notes", "Work.md"), "# Work\n")
    await writeFile(join(h.repoDir, "notes", "Overview.md"), "# Overview\n")

    await h.caller.projects.setDocumentPath({
      id: project.id,
      kind: "tasks",
      relPath: "notes/Work.md",
    })
    await h.caller.projects.setDocumentPath({
      id: project.id,
      kind: "main",
      relPath: join(h.repoDir, "notes", "Overview.md"),
    })

    expect(await h.caller.projects.get({ id: project.id })).toMatchObject({
      taskRelPath: "notes/Work.md",
      mainRelPath: "notes/Overview.md",
    })
    expect((await h.caller.projects.list()).find((row) => row.id === project.id)).toMatchObject({
      taskRelPath: "notes/Work.md",
      mainRelPath: "notes/Overview.md",
    })
  })

  test("refuses files outside the project, missing paths, and non-Markdown files", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    const outside = await mkdtemp(join(tmpdir(), "pi-lab-outside-"))
    await writeFile(join(outside, "outside.md"), "# Outside\n")
    await symlink(join(outside, "outside.md"), join(h.repoDir, "escape.md"))
    await writeFile(join(h.repoDir, "data.txt"), "text\n")

    for (const relPath of ["../outside.md", "escape.md", "missing.md", "data.txt"]) {
      await expect(
        h.caller.projects.setDocumentPath({ id: project.id, kind: "tasks", relPath }),
      ).rejects.toBeInstanceOf(TRPCError)
    }
    expect((await h.caller.projects.get({ id: project.id })).taskRelPath).toBeNull()
  })
})

describe("projects.clone", () => {
  test("clones a local source repo and stores the project", async () => {
    const source = await makeSourceRepo()
    const parentDir = await mkdtemp(join(tmpdir(), "pi-lab-clones-"))

    const project = await h.caller.projects.clone({ url: source, parentDir })

    // The folder name (hence the project name) is derived from the source URL.
    expect(project.name).toBe(basename(source))
    expect(project.repoPath).toBe(await realpath(join(parentDir, project.name)))
    expect(project.defaultBranch).toBe("main")
    expect(await isGitRepo(project.repoPath)).toBe(true)
    expect(await h.caller.projects.list()).toHaveLength(1)
  })

  test("derives the target folder from the URL, stripping a trailing .git", async () => {
    // A source whose directory name ends in `.git` (the conventional remote
    // form) so the derived folder name must have that suffix stripped.
    const source = await makeSourceRepo("study.git")
    const parentDir = await mkdtemp(join(tmpdir(), "pi-lab-clones-"))

    const project = await h.caller.projects.clone({ url: source, parentDir })
    expect(project.name).toBe("study")
    expect(project.repoPath).toBe(await realpath(join(parentDir, "study")))
  })

  test("refuses to clobber an existing target directory", async () => {
    const source = await makeSourceRepo()
    const parentDir = await mkdtemp(join(tmpdir(), "pi-lab-clones-"))
    await h.caller.projects.clone({ url: source, parentDir })

    await expect(h.caller.projects.clone({ url: source, parentDir })).rejects.toMatchObject({
      code: "CONFLICT",
    })
    // Still exactly one project — the second attempt didn't open a duplicate.
    expect(await h.caller.projects.list()).toHaveLength(1)
  })

  test("a bad remote is a clean BAD_REQUEST", async () => {
    const parentDir = await mkdtemp(join(tmpdir(), "pi-lab-clones-"))
    await expect(
      h.caller.projects.clone({
        url: join(parentDir, "does-not-exist-repo"),
        parentDir,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    expect(await h.caller.projects.list()).toHaveLength(0)
  })
})

describe("projects.createFromTemplate", () => {
  test("creates a Git project with no starter files from a fresh template", async () => {
    const parent = await mkdtemp(join(tmpdir(), "pi-lab-empty-tpl-"))
    const targetDir = join(parent, "study")
    const project = await h.caller.projects.createFromTemplate({ targetDir })
    expect(project.defaultBranch).toBe("main")
    expect((await readdir(project.repoPath)).sort()).toEqual([".git"])
    const { stdout } = await execFileAsync("git", [
      "-C",
      project.repoPath,
      "log",
      "-1",
      "--format=%s",
    ])
    expect(stdout.trim()).toBe("Initial commit")
  })

  test("copies the template in, skips cruft, inits a repo, and stores the project", async () => {
    const templateDir = await makeTemplate()
    await writeFile(join(templateDir, "RESEARCH.md"), "# Template research\n")
    const parent = await mkdtemp(join(tmpdir(), "pi-lab-tpl-"))
    const targetDir = join(parent, "study")

    const project = await h.caller.projects.createFromTemplate({ targetDir, templateDir })

    // A real git repo with a default branch, registered as exactly one project.
    expect(project.defaultBranch).toBe("main")
    expect(project.typeId).toBe("general")
    expect(project.repoPath).toBe(await realpath(targetDir))
    expect(await isGitRepo(project.repoPath)).toBe(true)
    expect(await h.caller.projects.list()).toHaveLength(1)

    const root = project.repoPath
    // Template contents copied, including a nested subdirectory.
    expect(await readFile(join(root, "README.md"), "utf8")).toBe("# template\n")
    expect(await readFile(join(root, "docs", "guide.md"), "utf8")).toBe("# guide\n")

    // Symlinks survive verbatim (not dereferenced): CLAUDE.md -> AGENTS.md.
    expect((await lstat(join(root, "CLAUDE.md"))).isSymbolicLink()).toBe(true)
    expect(await readlink(join(root, "CLAUDE.md"))).toBe("AGENTS.md")

    // Editor/VCS cruft is filtered out: no `.DS_Store`, and the template's own
    // `.git` (with its marker) never lands — only our fresh init's repo is present.
    expect(await exists(join(root, ".DS_Store"))).toBe(false)
    expect(await exists(join(root, ".git", "MARKER"))).toBe(false)

    // The copy is committed, not left dangling in the working tree.
    const { stdout } = await execFileAsync("git", ["-C", root, "status", "--porcelain"])
    expect(stdout.trim()).toBe("")
  })

  test("accepts an existing empty target directory", async () => {
    const templateDir = await makeTemplate()
    // mkdtemp yields a real, empty directory — copying into it is allowed.
    const targetDir = await mkdtemp(join(tmpdir(), "pi-lab-tpl-"))

    const project = await h.caller.projects.createFromTemplate({ targetDir, templateDir })
    expect(await isGitRepo(project.repoPath)).toBe(true)
    expect(await readFile(join(project.repoPath, "README.md"), "utf8")).toBe("# template\n")
  })

  test("copies only the selected template and external initialization files", async () => {
    const templateDir = await makeTemplate()
    const parent = await mkdtemp(join(tmpdir(), "pi-lab-tpl-"))
    const targetDir = join(parent, "study")
    const externalFile = join(parent, "LOCAL_NOTES.txt")
    await writeFile(externalFile, "local notes\n")

    const project = await h.caller.projects.createFromTemplate({
      targetDir,
      templateDir,
      templateFiles: [".gitignore"],
      externalFiles: [externalFile],
    })

    expect(await readFile(join(project.repoPath, ".gitignore"), "utf8")).toBe(".DS_Store\n")
    expect(await readFile(join(project.repoPath, "LOCAL_NOTES.txt"), "utf8")).toBe("local notes\n")
    expect(await exists(join(project.repoPath, "AGENTS.md"))).toBe(false)
    expect(await exists(join(project.repoPath, "README.md"))).toBe(false)
    expect(await exists(join(project.repoPath, "docs", "guide.md"))).toBe(false)
  })

  test("refuses to clobber a non-empty target", async () => {
    const templateDir = await makeTemplate()
    const targetDir = await mkdtemp(join(tmpdir(), "pi-lab-tpl-"))
    await writeFile(join(targetDir, "keep.txt"), "do not overwrite me")

    await expect(
      h.caller.projects.createFromTemplate({ targetDir, templateDir }),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    expect(await h.caller.projects.list()).toHaveLength(0)
  })

  test("a missing template directory is a clean NOT_FOUND", async () => {
    const parent = await mkdtemp(join(tmpdir(), "pi-lab-tpl-"))

    await expect(
      h.caller.projects.createFromTemplate({
        targetDir: join(parent, "study"),
        templateDir: join(parent, "no-such-template"),
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
    expect(await h.caller.projects.list()).toHaveLength(0)
  })

  test("with no templateDir, copies from the writable template under the data dir", async () => {
    // Pre-seed the writable template (`<dataDir>/template`) with a marker so the
    // default source is unambiguously what gets copied (the idempotent seed inside
    // createFromTemplate then leaves this edited copy untouched).
    const writable = join(h.dataDir, "template")
    await mkdir(writable, { recursive: true })
    await writeFile(join(writable, "MARKER.md"), "# from writable template\n")

    const parent = await mkdtemp(join(tmpdir(), "pi-lab-tpl-"))
    const targetDir = join(parent, "study")

    const project = await h.caller.projects.createFromTemplate({ targetDir })

    expect(await isGitRepo(project.repoPath)).toBe(true)
    expect(await readFile(join(project.repoPath, "MARKER.md"), "utf8")).toBe(
      "# from writable template\n",
    )
  })
})

describe("projects.list / get / touch / remove", () => {
  test("list returns opened projects", async () => {
    await h.caller.projects.open({ path: h.repoDir })
    const all = await h.caller.projects.list()
    expect(all.map((p) => p.repoPath)).toContain(h.repoDir)
  })

  test("get throws NOT_FOUND for an unknown id", async () => {
    await expect(h.caller.projects.get({ id: "missing" })).rejects.toBeInstanceOf(TRPCError)
  })

  test("touch bumps lastOpenedAt", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    const touched = await h.caller.projects.touch({ id: project.id })
    expect(touched.lastOpenedAt).toBeGreaterThanOrEqual(project.lastOpenedAt)
  })

  test("setArchived hides and restores a project without removing it from list or get", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })

    const hidden = await h.caller.projects.setArchived({ id: project.id, archived: true })
    expect(hidden.archivedAt).toEqual(expect.any(Number))
    expect((await h.caller.projects.get({ id: project.id })).archivedAt).toBe(hidden.archivedAt)
    expect((await h.caller.projects.list()).map((row) => row.id)).toContain(project.id)

    const restored = await h.caller.projects.setArchived({ id: project.id, archived: false })
    expect(restored.archivedAt).toBeNull()
    expect((await h.caller.projects.list()).map((row) => row.id)).toContain(project.id)
  })

  test("setArchived throws NOT_FOUND for an unknown project", async () => {
    await expect(
      h.caller.projects.setArchived({ id: "missing", archived: true }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
  })

  test("remove preserves a project during agent launch setup", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const launch = withAgentLaunchGuard({
      projectId: project.id,
      gitAvailable: true,
      liveAgentCount: () => 0,
      launch: () => gate,
    })
    try {
      await expect(h.caller.projects.remove({ id: project.id })).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      })
    } finally {
      release()
      await launch
    }
    await h.caller.projects.remove({ id: project.id })
  })

  test.each([
    "pending",
    "running",
  ] as const)("remove preserves a project with a %s automation", async (state) => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    const automation = h.db
      .insert(automations)
      .values({
        projectId: project.id,
        name: "Run",
        agentId: "fake-agent",
        recurrenceRule: "FREQ=DAILY",
        timezone: "UTC",
      })
      .returning()
      .get()
    h.db
      .insert(automationRuns)
      .values({ automationId: automation.id, scheduledFor: Date.now(), state })
      .run()
    await expect(h.caller.projects.remove({ id: project.id })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    })
    expect(await h.caller.projects.remove({ id: project.id, whenBusy: "stop-agents" })).toEqual({
      ok: false,
      agentsRunning: false,
      canStopAgents: false,
    })
    expect(await h.caller.projects.get({ id: project.id })).toMatchObject({ id: project.id })
  })

  test("remove preserves a project with a live agent", async () => {
    await h.dispose()
    h = await createHarness([LONG_FAKE_AGENT])
    const project = await h.caller.projects.open({ path: h.repoDir })
    const workspace = await h.caller.workspaces.ensureMain({ projectId: project.id })
    await h.caller.workspaces.launchAgent({
      workspaceId: workspace.id,
      agentId: LONG_FAKE_AGENT.id,
    })
    await expect(h.caller.projects.remove({ id: project.id })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    })
    expect((await h.caller.projects.get({ id: project.id })).id).toBe(project.id)
  })

  test("remove cannot lose a routine started during its final check", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    const automation = h.db
      .insert(automations)
      .values({
        projectId: project.id,
        name: "Run",
        agentId: "fake-agent",
        recurrenceRule: "FREQ=DAILY",
        timezone: "UTC",
      })
      .returning()
      .get()
    let started = false
    const liveAgents = h.activityMonitor.liveAgents.bind(h.activityMonitor)
    const monitor = vi.spyOn(h.activityMonitor, "liveAgents").mockImplementationOnce((id) => {
      // Model a scheduler continuation ready to admit a run while removal checks activity.
      queueMicrotask(() => {
        if (!h.db.select().from(projects).where(eq(projects.id, id)).get()) return
        h.db
          .insert(automationRuns)
          .values({ automationId: automation.id, scheduledFor: Date.now(), state: "running" })
          .run()
        started = true
      })
      return liveAgents(id)
    })
    try {
      const result = await h.caller.projects.remove({ id: project.id, whenBusy: "prompt" })
      const retained = (await h.caller.projects.list()).some((row) => row.id === project.id)
      expect({ started, retained }).toEqual({ started: !result.ok, retained: !result.ok })
    } finally {
      monitor.mockRestore()
    }
  })

  test("remove asks before stopping live agents and removes only their project", async () => {
    await h.dispose()
    h = await createHarness([LONG_FAKE_AGENT])
    const project = await h.caller.projects.open({ path: h.repoDir })
    const workspace = await h.caller.workspaces.ensureMain({ projectId: project.id })
    const session = await h.caller.workspaces.launchAgent({
      workspaceId: workspace.id,
      agentId: LONG_FAKE_AGENT.id,
    })
    const otherPath = join(h.repoDir, "other-project")
    await mkdir(otherPath)
    const other = await h.caller.projects.open({ path: otherPath })
    const otherWorkspace = await h.caller.workspaces.ensureMain({ projectId: other.id })
    const otherSession = await h.caller.workspaces.launchAgent({
      workspaceId: otherWorkspace.id,
      agentId: LONG_FAKE_AGENT.id,
    })

    expect(await h.caller.projects.remove({ id: project.id, whenBusy: "prompt" })).toEqual({
      ok: false,
      agentsRunning: true,
      canStopAgents: true,
    })
    expect(await h.caller.projects.get({ id: project.id })).toMatchObject({ id: project.id })
    expect(await h.client.list()).toContainEqual(
      expect.objectContaining({ id: session.sessionId, alive: true }),
    )
    expect(await h.caller.projects.remove({ id: project.id, whenBusy: "stop-agents" })).toEqual({
      ok: true,
    })
    expect(await h.caller.projects.list()).toMatchObject([{ id: other.id }])
    expect(await h.client.list()).not.toContainEqual(
      expect.objectContaining({ id: session.sessionId, alive: true }),
    )
    expect(await h.client.list()).toContainEqual(
      expect.objectContaining({ id: otherSession.sessionId, alive: true }),
    )
  })

  test("remove waits for a background result to be acknowledged, even after process exit", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    const job = await h.client.startProcess({
      command: process.execPath,
      args: ["-e", "process.stdout.write('result')"],
      cwd: h.repoDir,
      env: {},
      metadata: { projectId: project.id },
    })
    await expect(h.caller.projects.remove({ id: project.id })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    })
    await expect
      .poll(
        async () => (await h.client.listProcesses()).find((entry) => entry.id === job.id)?.alive,
      )
      .toBe(false)
    await expect(h.caller.projects.remove({ id: project.id })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    })
    await h.client.forgetProcess(job.id)
    await h.caller.projects.remove({ id: project.id })
    expect(await h.caller.projects.list()).toHaveLength(0)
  })

  test("remove forgets the project", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    await h.caller.projects.remove({ id: project.id })
    expect(await h.caller.projects.list()).toHaveLength(0)
  })
})

describe("project order", () => {
  /** Open sub-folders of the harness repo as projects, in the given order. */
  async function openProjects(names: string[]): Promise<(name: string) => string> {
    const ids = new Map<string, string>()
    for (const name of names) {
      const path = join(h.repoDir, name)
      await mkdir(path)
      ids.set(name, (await h.caller.projects.open({ path })).id)
    }
    return (name) => {
      const id = ids.get(name)
      if (id === undefined) throw new Error(`No test project ${name}`)
      return id
    }
  }

  async function listedNames(): Promise<string[]> {
    return (await h.caller.projects.list()).map((project) => project.name)
  }

  test("a new project goes first", async () => {
    await openProjects(["alpha", "beta", "gamma"])
    expect(await listedNames()).toEqual(["gamma", "beta", "alpha"])
  })

  test("reorder saves the order that list returns", async () => {
    const id = await openProjects(["alpha", "beta", "gamma"])
    await h.caller.projects.reorder({ ids: [id("alpha"), id("gamma"), id("beta")] })
    expect(await listedNames()).toEqual(["alpha", "gamma", "beta"])
  })

  test("opening or touching a project keeps the saved order", async () => {
    const id = await openProjects(["alpha", "beta", "gamma"])
    await h.caller.projects.reorder({ ids: [id("alpha"), id("beta"), id("gamma")] })
    await h.caller.projects.open({ path: join(h.repoDir, "gamma") })
    await h.caller.projects.touch({ id: id("beta") })
    expect(await listedNames()).toEqual(["alpha", "beta", "gamma"])
  })

  test("a project added after a reorder goes before all others", async () => {
    const id = await openProjects(["alpha", "beta"])
    await h.caller.projects.reorder({ ids: [id("alpha"), id("beta")] })
    await openProjects(["gamma"])
    expect(await listedNames()).toEqual(["gamma", "alpha", "beta"])
  })

  test("projects left out of a reorder follow it in their current order", async () => {
    const id = await openProjects(["alpha", "beta", "gamma"])
    await h.caller.projects.reorder({ ids: [id("alpha")] })
    expect(await listedNames()).toEqual(["alpha", "gamma", "beta"])
  })

  test("reorder refuses an unknown project and changes nothing", async () => {
    const id = await openProjects(["alpha", "beta"])
    await expect(h.caller.projects.reorder({ ids: [id("alpha"), "missing"] })).rejects.toThrow(
      "No project missing",
    )
    expect(await listedNames()).toEqual(["beta", "alpha"])
  })
})

describe("projects.setThumbnail", () => {
  const DATA_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA="

  test("keeps thumbnail bytes out of lists and serves card and badge separately", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    expect(project.thumbnail).toBeNull()

    const updated = await h.caller.projects.setThumbnail({ id: project.id, dataUrl: DATA_URL })
    expect(updated.thumbnail).toBe(DATA_URL)

    expect((await h.caller.projects.get({ id: project.id })).thumbnail).toBe(DATA_URL)
    const listed = (await h.caller.projects.list()).find((p) => p.id === project.id)
    expect(listed?.hasThumbnail).toBe(true)
    expect(listed).not.toHaveProperty("thumbnail")
    expect(await h.caller.projects.thumbnail({ id: project.id, variant: "card" })).toEqual({
      dataUrl: DATA_URL,
      tooLarge: false,
    })
    const badge = await h.caller.projects.thumbnail({ id: project.id, variant: "badge" })
    expect(badge.dataUrl).toMatch(/^data:image\/png;base64,/)
    expect(badge.tooLarge).toBe(false)
  })

  test("rejects an oversized GIF and keeps prior artwork", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    await h.caller.projects.setThumbnail({ id: project.id, dataUrl: DATA_URL })
    const gif = Buffer.alloc(1_000_001)
    gif.write("GIF89a", 0, "ascii")
    gif.writeUInt16LE(1, 6)
    gif.writeUInt16LE(1, 8)
    const oversizedGif = `data:image/gif;base64,${gif.toString("base64")}`
    await expect(
      h.caller.projects.setThumbnail({ id: project.id, dataUrl: oversizedGif }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    expect((await h.caller.projects.get({ id: project.id })).thumbnail).toBe(DATA_URL)
  })

  test("accepts a GIF at exactly 1,000,000 decoded bytes", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    const gif = Buffer.alloc(1_000_000)
    gif.write("GIF89a", 0, "ascii")
    gif.writeUInt16LE(1, 6)
    gif.writeUInt16LE(1, 8)
    const dataUrl = `data:image/gif;base64,${gif.toString("base64")}`
    await h.caller.projects.setThumbnail({ id: project.id, dataUrl })
    expect(await h.caller.projects.thumbnail({ id: project.id, variant: "card" })).toEqual({
      dataUrl,
      tooLarge: false,
    })
  })

  test("an old oversized row has a visible fallback and can be cleared", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    const oldDataUrl = `data:image/png;base64,${Buffer.alloc(1_000_001).toString("base64")}`
    h.db.update(projects).set({ thumbnail: oldDataUrl }).where(eq(projects.id, project.id)).run()
    const listed = (await h.caller.projects.list()).find((row) => row.id === project.id)
    expect(listed?.hasThumbnail).toBe(true)
    expect(listed).not.toHaveProperty("thumbnail")
    expect(await h.caller.projects.thumbnail({ id: project.id, variant: "card" })).toEqual({
      dataUrl: null,
      tooLarge: true,
    })
    await h.caller.projects.setThumbnail({ id: project.id, dataUrl: null })
    expect(
      (await h.caller.projects.list()).find((row) => row.id === project.id)?.hasThumbnail,
    ).toBe(false)
  })

  test("clears the thumbnail with dataUrl: null", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    await h.caller.projects.setThumbnail({ id: project.id, dataUrl: DATA_URL })

    const cleared = await h.caller.projects.setThumbnail({ id: project.id, dataUrl: null })
    expect(cleared.thumbnail).toBeNull()
    expect((await h.caller.projects.get({ id: project.id })).thumbnail).toBeNull()
  })

  test("rejects a non-data URL", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    await expect(
      h.caller.projects.setThumbnail({ id: project.id, dataUrl: "https://example.com/x.png" }),
    ).rejects.toBeInstanceOf(TRPCError)
  })

  test("rejects a truncated PNG as BAD_REQUEST before decoding", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    await expect(
      h.caller.projects.setThumbnail({
        id: project.id,
        dataUrl: `data:image/png;base64,${Buffer.from("89504e470d0a1a0a", "hex").toString("base64")}`,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
  })

  test("throws NOT_FOUND for an unknown project", async () => {
    await expect(
      h.caller.projects.setThumbnail({ id: "missing", dataUrl: DATA_URL }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
  })

  test("setting a thumbnail clears any stored gradient (one artwork at a time)", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    await h.caller.projects.setGradient({
      id: project.id,
      gradient: { seed: 7, palette: ["#FFC700"] },
    })

    const updated = await h.caller.projects.setThumbnail({ id: project.id, dataUrl: DATA_URL })
    expect(updated.thumbnail).toBe(DATA_URL)
    expect(updated.gradient).toBeNull()
  })

  test("setting a thumbnail replaces Digital Rain", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    await h.caller.projects.setDigitalRain({ id: project.id, enabled: true })

    const updated = await h.caller.projects.setThumbnail({ id: project.id, dataUrl: DATA_URL })
    expect(updated.digitalRain).toBe(false)
  })
})

describe("projects.setGradient", () => {
  test("persists a { seed, palette } gradient and surfaces it in list/get", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    expect(project.gradient).toBeNull()

    const gradient = { seed: 12345, palette: ["#FFC700", "#18A0FB"] }
    const updated = await h.caller.projects.setGradient({ id: project.id, gradient })
    expect(updated.gradient).toEqual(gradient)

    expect((await h.caller.projects.get({ id: project.id })).gradient).toEqual(gradient)
    const listed = (await h.caller.projects.list()).find((p) => p.id === project.id)
    expect(listed?.gradient).toEqual(gradient)
  })

  test("generating a gradient clears any thumbnail", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    await h.caller.projects.setThumbnail({
      id: project.id,
      dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA=",
    })

    const updated = await h.caller.projects.setGradient({
      id: project.id,
      gradient: { seed: 1, palette: ["#EE46D3"] },
    })
    expect(updated.gradient).toEqual({ seed: 1, palette: ["#EE46D3"] })
    expect(updated.thumbnail).toBeNull()
  })

  test("generating a gradient replaces Digital Rain", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    await h.caller.projects.setDigitalRain({ id: project.id, enabled: true })

    const updated = await h.caller.projects.setGradient({
      id: project.id,
      gradient: { seed: 1, palette: ["#EE46D3"] },
    })
    expect(updated.digitalRain).toBe(false)
  })

  test("clears the gradient with gradient: null", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    await h.caller.projects.setGradient({
      id: project.id,
      gradient: { seed: 3, palette: ["#000"] },
    })

    const cleared = await h.caller.projects.setGradient({ id: project.id, gradient: null })
    expect(cleared.gradient).toBeNull()
  })

  test("throws NOT_FOUND for an unknown project", async () => {
    await expect(
      h.caller.projects.setGradient({ id: "missing", gradient: { seed: 1, palette: ["#000"] } }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
  })
})

describe("projects Digital Rain", () => {
  test("persists Digital Rain as the sole card artwork", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    await h.caller.projects.setThumbnail({
      id: project.id,
      dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA=",
    })

    const updated = await h.caller.projects.setDigitalRain({ id: project.id, enabled: true })
    expect(updated.digitalRain).toBe(true)
    expect(updated.thumbnail).toBeNull()
    expect(updated.gradient).toBeNull()
    expect((await h.caller.projects.get({ id: project.id })).digitalRain).toBe(true)
  })

  test("samples printable ASCII from small project text files and ignores build output", async () => {
    await writeFile(join(h.repoDir, "rain-source.ts"), "const RAIN_SOURCE = '<matrix>';\n")
    await mkdir(join(h.repoDir, "node_modules"))
    await writeFile(join(h.repoDir, "node_modules", "ignored.ts"), "IGNORE_ME")
    const project = await h.caller.projects.open({ path: h.repoDir })

    const sample = await h.caller.projects.digitalRainCharacters({ id: project.id })
    expect(sample.characters).toMatch(/^[!-~]+$/)
    expect(sample.characters).toContain("RAIN_SOURCE")
    expect(sample.characters).not.toContain("IGNORE_ME")
  })

  test("rejects character sampling for an unknown project", async () => {
    await expect(h.caller.projects.digitalRainCharacters({ id: "missing" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    })
  })
})

describe("projects.setMetadata", () => {
  const METADATA = {
    collaborators: "Ada Lovelace, Alan Turing",
    venue: "NeurIPS 2026",
    deadline: "2026-11-30",
    emojiTags: ["🔬", "🚀"],
    referenceLinks: [
      { url: "https://example.com/paper", label: "Preprint" },
      { url: "https://example.com/code" },
    ],
  }

  test("persists metadata and surfaces it in list/get", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    expect(project.metadata).toBeNull()

    const updated = await h.caller.projects.setMetadata({ id: project.id, metadata: METADATA })
    expect(updated.metadata).toEqual(METADATA)

    // Survives a fresh read (i.e. it round-trips through the DB, not just the return).
    expect((await h.caller.projects.get({ id: project.id })).metadata).toEqual(METADATA)
    const listed = (await h.caller.projects.list()).find((p) => p.id === project.id)
    expect(listed?.metadata).toEqual(METADATA)
  })

  test("clears metadata with metadata: null", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    await h.caller.projects.setMetadata({ id: project.id, metadata: METADATA })

    const cleared = await h.caller.projects.setMetadata({ id: project.id, metadata: null })
    expect(cleared.metadata).toBeNull()
    expect((await h.caller.projects.get({ id: project.id })).metadata).toBeNull()
  })

  test("keeps the paper auto-detect choice the card dialog does not carry", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    h.db
      .update(projects)
      .set({ metadata: { paperAutoDetect: false } })
      .where(eq(projects.id, project.id))
      .run()
    const updated = await h.caller.projects.setMetadata({
      id: project.id,
      metadata: { venue: "ICML" },
    })
    expect(updated.metadata).toEqual({ venue: "ICML", paperAutoDetect: false })
  })

  test("throws NOT_FOUND for an unknown project", async () => {
    await expect(
      h.caller.projects.setMetadata({ id: "missing", metadata: METADATA }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
  })
})

describe("projects.setStage", () => {
  test("sets, reads back, and clears the project stage, keeping other metadata", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    await h.caller.projects.setMetadata({ id: project.id, metadata: { venue: "NeurIPS" } })

    const updated = await h.caller.projects.setStage({ id: project.id, stage: "experiments" })
    expect(updated.metadata).toEqual({ venue: "NeurIPS", stage: "experiments" })
    expect((await h.caller.projects.get({ id: project.id })).metadata?.stage).toBe("experiments")
    const listed = (await h.caller.projects.list()).find((p) => p.id === project.id)
    expect(listed?.metadata?.stage).toBe("experiments")

    // The card's metadata dialog does not carry the stage; saving it keeps the stage.
    await h.caller.projects.setMetadata({ id: project.id, metadata: { venue: "ICML" } })
    expect((await h.caller.projects.get({ id: project.id })).metadata).toEqual({
      venue: "ICML",
      stage: "experiments",
    })

    const cleared = await h.caller.projects.setStage({ id: project.id, stage: null })
    expect(cleared.metadata).toEqual({ venue: "ICML" })
  })

  test("refuses an unknown stage and an unknown project", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    await expect(
      h.caller.projects.setStage({ id: project.id, stage: "done" as never }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    expect((await h.caller.projects.get({ id: project.id })).metadata).toBeNull()
    await expect(
      h.caller.projects.setStage({ id: "missing", stage: "planning" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
  })
})

test("project details survive reopen and preserve hidden metadata", async () => {
  const project = await h.caller.projects.open({
    path: h.repoDir,
    details: {
      name: "Chosen name",
      typeId: "manuscript",
      deadline: null,
      agentId: null,
    },
  })
  expect(project.name).toBe("Chosen name")
  await h.caller.projects.setMetadata({
    id: project.id,
    metadata: { collaborators: "Ada", venue: "Journal" },
  })
  const edited = await h.caller.projects.updateDetails({
    id: project.id,
    details: {
      name: "Edited name",
      typeId: "software",
      deadline: "2027-01-02",
      agentId: null,
      textTags: [{ label: "Review", color: "blue" }],
    },
  })
  expect(edited.metadata).toMatchObject({
    collaborators: "Ada",
    venue: "Journal",
    deadline: "2027-01-02",
    textTags: [{ label: "Review", color: "blue" }],
  })
  const reopened = await h.caller.projects.open({ path: h.repoDir })
  expect(reopened.name).toBe("Edited name")
  expect(reopened.typeId).toBe("software")
})

test("saving details keeps metadata written while the agent config file is written", async () => {
  await h.caller.settings.updateAgents({ projectConfigStorage: "project" })
  const project = await h.caller.projects.open({ path: h.repoDir })
  const details = { name: "Edited", typeId: "software" as const, deadline: null, agentId: null }
  // The stage is set while updateDetails waits on the agent config file write.
  const saving = h.caller.projects.updateDetails({ id: project.id, details })
  await h.caller.projects.setStage({ id: project.id, stage: "experiments" })
  const saved = await saving
  expect(saved.name).toBe("Edited")
  expect(saved.metadata?.stage).toBe("experiments")
  expect((await h.caller.projects.get({ id: project.id })).metadata?.stage).toBe("experiments")
})

test("adding details accepts symlinked project Markdown and leaves no row after config failure", async () => {
  const target = join(h.dataDir, "outside-project.md")
  await writeFile(target, "# Existing private project")
  await symlink(target, join(h.repoDir, "PROJECT.md"))
  await h.caller.settings.updateAgents({ projectConfigStorage: "project" })
  const outside = join(h.dataDir, "outside-config")
  await mkdir(outside)
  await symlink(outside, join(h.repoDir, ".pi-lab"))
  const details = {
    name: "Private project",
    typeId: "software" as const,
    deadline: null,
    agentId: null,
  }
  await expect(h.caller.projects.open({ path: h.repoDir, details })).rejects.toMatchObject({
    code: "FORBIDDEN",
  })
  expect(await h.caller.projects.list()).toEqual([])
  await h.caller.settings.updateAgents({ projectConfigStorage: "app" })
  const project = await h.caller.projects.open({ path: h.repoDir, details })
  expect(project.name).toBe("Private project")
  expect(await readFile(target, "utf8")).toBe("# Existing private project")
})

test("explicit unselected type stays general on add and can clear an edited type", async () => {
  await writeFile(join(h.repoDir, "PROJECT.md"), "# Software marker")
  const details = {
    name: "Untyped project",
    typeId: "general" as const,
    deadline: null,
    agentId: null,
  }
  const added = await h.caller.projects.open({ path: h.repoDir, details })
  expect(added.typeId).toBe("general")
  await h.caller.projects.updateDetails({
    id: added.id,
    details: { ...details, typeId: "software" },
  })
  const cleared = await h.caller.projects.updateDetails({ id: added.id, details })
  expect(cleared.typeId).toBe("general")
  expect((await h.caller.projects.open({ path: h.repoDir })).typeId).toBe("general")
})

test("Edit project's analysis format override is saved, kept by setMetadata, and cleared with null", async () => {
  const project = await h.caller.projects.open({ path: h.repoDir })
  const details = { name: "Project", typeId: "software" as const, deadline: null, agentId: null }

  await h.caller.projects.updateDetails({
    id: project.id,
    details: { ...details, analysisFormat: "ipynb" },
  })
  await h.caller.projects.setMetadata({ id: project.id, metadata: { venue: "Journal" } })
  expect((await h.caller.projects.get({ id: project.id })).metadata?.analysisFormat).toBe("ipynb")

  // Details saved without the field leave the override as it is.
  await h.caller.projects.updateDetails({ id: project.id, details })
  expect((await h.caller.projects.get({ id: project.id })).metadata?.analysisFormat).toBe("ipynb")

  const cleared = await h.caller.projects.updateDetails({
    id: project.id,
    details: { ...details, analysisFormat: null },
  })
  expect(cleared.metadata?.analysisFormat).toBeUndefined()
})

test("project copies require the same SSH origin before opening a folder", async () => {
  const source = await makeSourceRepo()
  const path = await makeSourceRepo()
  const project = await h.caller.projects.open({ path: source })
  const projectId = project.id
  const url = "git@github.com:example/test.git"
  await execFileAsync("git", ["-C", source, "remote", "add", "origin", url])
  expect(await h.caller.projects.copyOrigin({ projectId })).toBe(url)
  await execFileAsync("git", [
    "-C",
    path,
    "remote",
    "add",
    "origin",
    "git@github.com:example/other.git",
  ])
  await expect(h.caller.projects.linkCopy({ path, url })).rejects.toThrow("same")
  expect((await h.caller.projects.list()).some((item) => item.repoPath === path)).toBe(false)
  await execFileAsync("git", ["-C", path, "remote", "set-url", "origin", url])
  expect((await h.caller.projects.linkCopy({ path, url })).repoPath).toBe(path)
  await execFileAsync("git", [
    "-C",
    source,
    "remote",
    "set-url",
    "origin",
    "https://token@example.com/test.git",
  ])
  await expect(h.caller.projects.copyOrigin({ projectId })).rejects.toThrow("SSH")
})
