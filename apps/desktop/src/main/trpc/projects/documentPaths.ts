import { realpath, stat } from "node:fs/promises"
import { extname, isAbsolute, relative, resolve, sep } from "node:path"
import { agentSessions, type PiLabDatabase, projects } from "@pi-lab/local-db"
import { TRPCError } from "@trpc/server"
import { and, eq } from "drizzle-orm"

/** Validate a selected Markdown file and retain a relative, portable path. */
export async function selectedMarkdownPath(repoPath: string, relPath: string): Promise<string> {
  if (extname(relPath).toLowerCase() !== ".md") {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Select a project Markdown file" })
  }
  const root = await realpath(repoPath)
  const candidate = resolve(root, relPath)
  const storedPath = relative(root, candidate)
  if (
    storedPath === "" ||
    storedPath === ".." ||
    storedPath.startsWith(`..${sep}`) ||
    isAbsolute(storedPath)
  ) {
    throw new TRPCError({ code: "FORBIDDEN", message: "File is outside this project" })
  }
  const file = await stat(candidate).catch(() => null)
  if (!file?.isFile()) {
    throw new TRPCError({ code: "NOT_FOUND", message: `Markdown file not found: ${relPath}` })
  }
  const realCandidate = await realpath(candidate)
  const realRelative = relative(root, realCandidate)
  if (
    realRelative === "" ||
    realRelative === ".." ||
    realRelative.startsWith(`..${sep}`) ||
    isAbsolute(realRelative)
  ) {
    throw new TRPCError({ code: "FORBIDDEN", message: "File is outside this project" })
  }
  return storedPath.split(sep).join("/")
}

/** Follow selected files and folders renamed in the project's main checkout. */
export async function moveDocumentPaths(
  db: PiLabDatabase,
  projectId: string,
  from: string,
  to: string,
): Promise<void> {
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
  if (!project) return
  for (const key of ["taskRelPath", "mainRelPath"] as const) {
    const path = project[key]
    if (!path || (path !== from && !path.startsWith(`${from}/`))) continue
    // Moving a relative symlink can change its target. Fall back to discovery
    // when the new path no longer selects a Markdown file inside the project.
    const moved = await selectedMarkdownPath(project.repoPath, to + path.slice(from.length)).catch(
      (error: unknown) => {
        if (
          error instanceof TRPCError &&
          ["NOT_FOUND", "BAD_REQUEST", "FORBIDDEN"].includes(error.code)
        )
          return null
        throw error
      },
    )
    db.transaction((tx) => {
      // Keep any new selection the user made while the file was checked.
      const result = tx
        .update(projects)
        .set({ [key]: moved, updatedAt: Date.now() })
        .where(and(eq(projects.id, projectId), eq(projects[key], path)))
        .run()
      if (!result.changes || key !== "taskRelPath" || !moved) return
      // Task reviews read the main checkout even for agents working in a worktree.
      tx.update(agentSessions)
        .set({ taskRelPath: moved })
        .where(and(eq(agentSessions.projectId, projectId), eq(agentSessions.taskRelPath, path)))
        .run()
    })
  }
}
