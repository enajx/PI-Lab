import { z } from "zod"

const profile = z.object({
  agentId: z.string(),
  prompt: z.string(),
  skills: z.array(z.string()),
  memory: z.string(),
  sessionId: z.string().nullable(),
})
export type ProjectLab = z.infer<typeof profile>

/** Keep the brief and session pointer together, scoped to this registered project. */
export function labKey(projectId: string): string {
  return `pi-lab.lab.project.${projectId}`
}

export function readLab(projectId: string): ProjectLab | null {
  const saved = localStorage.getItem(labKey(projectId))
  return saved === null ? null : profile.parse(JSON.parse(saved))
}

/** Include only explicitly chosen skill paths. The agent can load them on demand. */
export function briefing(lab: ProjectLab, includeMemory: boolean): string {
  return [
    "You are the orchestrator for this project. Keep its work and decisions separate from other projects. Wait for the user to give you a task.",
    lab.prompt.trim(),
    lab.skills.length ? `Consult these skills as needed:\n${lab.skills.join("\n")}` : "",
    includeMemory && lab.memory.trim() ? `Project memory:\n${lab.memory.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n\n")
}
