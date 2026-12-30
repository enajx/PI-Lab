import { z } from "zod"

const metric = z.string().trim().min(1).max(1024)
const rule = z.discriminatedUnion("op", [
  z.object({ metric, op: z.enum(["above", "below"]), value: z.number().finite() }),
  z.object({ metric, op: z.literal("nan"), value: z.null() }),
])

export const alertSettings = z.object({
  completed: z.boolean(),
  failed: z.boolean(),
  stalled: z.boolean(),
  rules: z.array(rule).max(32),
})
export type ExperimentAlerts = z.infer<typeof alertSettings>
export type AlertRule = z.infer<typeof rule>
