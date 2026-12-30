import { isAbsolute, relative, sep } from "node:path"

/** True when `path` is strictly inside `folder` (both real, absolute paths). */
function strictlyInside(folder: string, path: string): boolean {
  const rel = relative(folder, path)
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * The folder a project file really is in: the project, or its private repo. A public
 * repo can keep private files in `<project>-private` next to it and link them. Null for
 * any other place, so a cloned repo cannot link to the rest of the disk. Both paths must
 * be real (after symlinks).
 */
export function projectRootOf(project: string, path: string): string | null {
  return [project, `${project}-private`].find((folder) => strictlyInside(folder, path)) ?? null
}
