import { basename } from "node:path"
import { type GitChange, parseStatusV2 } from "./parseStatus"
import { GitError, runGit } from "./runGit"

export type { ChangeStatus, GitChange } from "./parseStatus"
export { GitError } from "./runGit"

/** Return false for paths outside a Git working tree. */
export async function isGitRepo(dir: string): Promise<boolean> {
  try {
    const { stdout } = await runGit(dir, ["rev-parse", "--is-inside-work-tree"], {
      timeoutMs: 10_000,
    })
    return stdout.trim() === "true"
  } catch {
    return false
  }
}

/** Fall back to the given directory name if the repo root is unavailable. */
export async function repoName(dir: string): Promise<string> {
  try {
    const root = await repoRoot(dir)
    return basename(root)
  } catch {
    return basename(dir)
  }
}

export async function repoRoot(dir: string): Promise<string> {
  const { stdout } = await runGit(dir, ["rev-parse", "--show-toplevel"], {
    timeoutMs: 10_000,
  })
  return stdout.trim()
}

/** Resolve the default branch from origin/HEAD, config, then the current branch. */
export async function resolveDefaultBranch(dir: string): Promise<string | null> {
  const fromRemote = await runGit(dir, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], {
    timeoutMs: 10_000,
    allowFailure: true,
  })
  const remoteRef = fromRemote.stdout.trim()
  if (remoteRef) {
    const slash = remoteRef.indexOf("/")
    return slash >= 0 ? remoteRef.slice(slash + 1) : remoteRef
  }

  const fromConfig = await runGit(dir, ["config", "--get", "init.defaultBranch"], {
    timeoutMs: 10_000,
    allowFailure: true,
  })
  const configured = fromConfig.stdout.trim()
  if (configured) return configured

  return currentBranch(dir)
}

/** Return the current branch, including an unborn branch; null for detached HEAD. */
export async function currentBranch(dir: string): Promise<string | null> {
  const { stdout } = await runGit(dir, ["rev-parse", "--abbrev-ref", "HEAD"], {
    timeoutMs: 10_000,
    allowFailure: true,
  })
  const name = stdout.trim()
  if (!name || name === "HEAD") {
    // A new repo may have a symbolic branch even before its first commit.
    const symbolic = await runGit(dir, ["symbolic-ref", "--short", "HEAD"], {
      timeoutMs: 10_000,
      allowFailure: true,
    })
    const ref = symbolic.stdout.trim()
    return ref || null
  }
  return name
}

/** Local heads only. Do not offer tags or remote refs to git switch. */
export async function localBranches(dir: string): Promise<string[]> {
  const { stdout } = await runGit(dir, [
    "for-each-ref",
    "--format=%(refname:lstrip=2)",
    "refs/heads",
  ])
  return stdout.split("\n").filter(Boolean)
}

export async function branchExists(dir: string, name: string): Promise<boolean> {
  const { stdout } = await runGit(dir, ["show-ref", "--verify", "--quiet", `refs/heads/${name}`], {
    timeoutMs: 10_000,
    allowFailure: true,
  })
  // allowFailure discards the exit code, so query refs for a definite answer.
  void stdout
  const { stdout: listed } = await runGit(
    dir,
    ["for-each-ref", "--format=%(refname:short)", `refs/heads/${name}`],
    { timeoutMs: 10_000, allowFailure: true },
  )
  return listed.trim() === name
}

export interface AddWorktreeOptions {
  /** Create a branch by default. */
  createBranch?: boolean
}

/** The last queued worktree add or remove per repository folder; it never rejects. */
const worktreeQueues = new Map<string, Promise<void>>()

/**
 * Run worktree adds and removes of one repository one at a time. Git does not
 * guard `.git/worktrees` against itself: a `git worktree add` that runs while
 * another add is writing there can fail with "failed to read
 * .git/worktrees/<name>/commondir", e.g. when two agents start at once.
 */
function oneWorktreeChangeAtATime<T>(repoDir: string, change: () => Promise<T>): Promise<T> {
  const previous = worktreeQueues.get(repoDir) ?? Promise.resolve()
  const result = previous.then(change)
  const done = result.then(
    () => undefined,
    () => undefined,
  )
  worktreeQueues.set(repoDir, done)
  void done.then(() => {
    if (worktreeQueues.get(repoDir) === done) worktreeQueues.delete(repoDir)
  })
  return result
}

/** Add a worktree, creating its branch unless `createBranch` is false. */
export async function addWorktree(
  repoDir: string,
  worktreeDir: string,
  branch: string,
  baseBranch?: string,
  options: AddWorktreeOptions = {},
): Promise<void> {
  const createBranch = options.createBranch ?? true
  const args = ["worktree", "add"]
  if (createBranch) {
    args.push("-b", branch, worktreeDir)
    if (baseBranch) args.push(baseBranch)
  } else {
    args.push(worktreeDir, branch)
  }
  await oneWorktreeChangeAtATime(repoDir, () => runGit(repoDir, args))
}

/**
 * True when the working tree has staged, unstaged or untracked changes. Runs
 * with `--no-optional-locks`, so a status check that repeats (the window status
 * bar) never takes `.git/index.lock` and makes an agent's `git add` or
 * `git commit` in the same checkout fail. Untracked folders are not expanded.
 */
export async function hasChanges(dir: string): Promise<boolean> {
  const { stdout } = await runGit(
    dir,
    ["--no-optional-locks", "status", "--porcelain", "--untracked-files=normal"],
    { timeoutMs: 10_000 },
  )
  return stdout.trim() !== ""
}

/** Force-remove a worktree and prune Git metadata; tolerate one already gone. */
export async function removeWorktree(repoDir: string, worktreeDir: string): Promise<void> {
  await oneWorktreeChangeAtATime(repoDir, async () => {
    try {
      await runGit(repoDir, ["worktree", "remove", "--force", worktreeDir])
    } catch (error) {
      if (!(error instanceof GitError)) throw error
      const stderr = error.stderr.toLowerCase()
      const alreadyGone = stderr.includes("is not a working tree") || stderr.includes("not found")
      if (!alreadyGone) throw error
    }
    await runGit(repoDir, ["worktree", "prune"], { allowFailure: true })
  })
}

export async function status(dir: string): Promise<GitChange[]> {
  const { stdout } = await runGit(dir, ["status", "--porcelain=v2", "--untracked-files=all", "-z"])
  return parseStatusV2(stdout)
}
