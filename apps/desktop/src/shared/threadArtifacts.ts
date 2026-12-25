import { z } from "zod"

export const artifactThreadSchema = z.object({
  projectId: z.string().min(1),
  sessionId: z.string().min(1),
  childId: z.string().min(1).nullable(),
})

export const artifactWindowSchema = artifactThreadSchema.extend({
  relPath: z.string().min(1),
  showContext: z.boolean(),
  machineId: z.string().min(1).nullable(),
})

export type ArtifactWindow = z.infer<typeof artifactWindowSchema>
