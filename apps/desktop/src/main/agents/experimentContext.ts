import { join } from "node:path"
import { getSettingsOrDefaults, projects } from "@pi-lab/local-db"
import { eq } from "drizzle-orm"
import type { AppContext } from "../trpc/context"

/** Give interactive agents the project's shared index even in a worktree. */
export function experimentContext(ctx: AppContext, projectId: string): string | undefined {
  const { editor } = getSettingsOrDefaults(ctx.db)
  if (!ctx.bundledSkillsDir) return undefined
  const project = ctx.db.select().from(projects).where(eq(projects.id, projectId)).get()
  if (!project || !(project.metadata?.experimentWrapper ?? editor.experimentWrapper))
    return undefined
  const folder = join(ctx.bundledSkillsDir, "register-experiment")
  const index = join(
    project.repoPath,
    project.metadata?.experimentRunsFile ?? editor.experimentRunsFile,
  )
  const results = project.metadata?.resultsFolder ?? editor.experimentResultsFolder
  return [
    "PI Lab experiment tracking is enabled. Only when asked to launch an experiment,",
    `follow the bundled skill at ${JSON.stringify(join(folder, "SKILL.md"))}.`,
    `Use pilab track via node and the script at ${JSON.stringify(join(folder, "pilab"))}`,
    `with a fresh run folder under the relative path ${JSON.stringify(results)}. PI Lab reads wrapped runs directly in registered worktrees.`,
    `Keep the experiment index ${JSON.stringify(index)} in sync at launch and when you learn the outcome. Preserve other entries.`,
    "Report any tracking or index update failure.",
  ].join(" ")
}
