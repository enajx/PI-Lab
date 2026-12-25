import { readFile, realpath } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { load } from "js-yaml"
import { z } from "zod"

const configSchema = z.object({ port: z.number().int().min(1).max(65535).optional() })
const settingsSchema = z.object({
  projects: z.array(z.object({ root: z.string().min(1), name: z.string().min(1) })),
})

/** Follow exptrack's config location, including the CLI override. */
export function trackerConfigPath(): string {
  return process.env.EXPTRACK_CONFIG ?? join(homedir(), ".config", "exp-tracking", "config.yaml")
}

/** Match the local project against the running hub. Keep its other settings out of the renderer. */
export async function experimentTrackerUrl(
  configFile: string,
  repoPath: string | null,
): Promise<string> {
  const yaml = await readFile(configFile, "utf8")
  const port = configSchema.parse(load(yaml) ?? {}).port ?? 42800
  const base = `http://127.0.0.1:${port}/`
  const response = await fetch(`${base}api/settings`, {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) throw new Error(`Experiment tracker returned HTTP ${response.status}`)
  const { projects } = settingsSchema.parse(await response.json())
  // PI Lab saves real paths. The hub may have a symlink or a missing project.
  if (repoPath) {
    for (const { root, name } of projects) {
      const path = await realpath(root).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "ENOTDIR" || error.code === "EACCES")
          return null
        throw error
      })
      if (path === repoPath) return `${base}?project=${encodeURIComponent(name)}`
    }
  }
  return base
}
