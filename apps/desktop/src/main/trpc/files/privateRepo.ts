import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"

/** True when `path` is strictly inside `folder` (both real, absolute paths). */
function strictlyInside(folder: string, path: string): boolean {
  const rel = relative(folder, path)
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * The main checkout of a Git worktree, or `project` itself. Git keeps a link in both
 * directions. Both are checked, so a folder cannot claim to belong to another repo.
 */
function mainCheckout(project: string): string {
  const pointer = join(project, ".git")
  if (!lstatSync(pointer, { throwIfNoEntry: false })?.isFile()) return project
  const target = /^gitdir: (.+)$/m.exec(readFileSync(pointer, "utf8"))?.[1]
  if (!target) return project
  const own = resolve(project, target)
  const back = join(own, "gitdir")
  const main = dirname(dirname(dirname(own)))
  if (dirname(own) !== join(main, ".git", "worktrees") || !existsSync(back)) return project
  const returned = resolve(own, readFileSync(back, "utf8").trim())
  if (!existsSync(returned) || realpathSync(returned) !== pointer) return project
  return realpathSync(main)
}

/**
 * The folder a project file really is in: the project, or its private repo. A public
 * repo can keep private files in `<project>-private` next to it and link them. A worktree
 * uses the private repo of its main checkout. Null for any other place, so a cloned repo
 * cannot link to the rest of the disk. Both paths must be real (after symlinks).
 */
export function projectRootOf(project: string, path: string): string | null {
  if (strictlyInside(project, path)) return project
  const own = `${mainCheckout(project)}-private`
  return strictlyInside(own, path) ? own : null
}
