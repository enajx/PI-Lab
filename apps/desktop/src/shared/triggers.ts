import { z } from "zod"
export const sources = [
  "time",
  "experiment",
  "file",
  "task",
  "agent",
  "zotero",
  "label",
  "ci",
] as const
export const actions = ["agent", "skill", "message", "script", "notification", "todo"] as const
export const checkIntervalSchema = z.number().int().min(1).max(43200)
export const triggerSchema = z.object({
  source: z.enum(sources),
  action: z.enum(actions),
  watch: z.string(),
  pattern: z.string(),
  intervalMinutes: checkIntervalSchema,
  maxRuns: z.number().int().min(1).max(1000),
  group: z.boolean(),
  contains: z.string(),
  exclude: z.string(),
  stopFile: z.string().optional(),
  cwd: z.string(),
  target: z.string(),
})
export type Trigger = z.infer<typeof triggerSchema>
export type EventDetails = Record<string, string>
export type Source = Trigger["source"]
