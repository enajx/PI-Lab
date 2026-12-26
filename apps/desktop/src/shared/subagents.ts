import { z } from "zod"

/** Parent IDs point to the live PI Lab session or another row in that session. */
export const subagentSchema = z.object({
  id: z.string(),
  parentId: z.string(),
  sessionId: z.string(),
  name: z.string(),
  depth: z.number().int().positive(),
  status: z.enum(["working", "idle", "unknown"]),
  model: z.string().optional(),
  savedHistory: z.boolean().optional(),
  persistent: z.boolean().optional(),
  pendingDecision: z.boolean().optional(),
})
export type Subagent = z.infer<typeof subagentSchema>

/** The graph and Threads both start with direct children only. */
export function visibleSubagents(rows: Subagent[], showDeeper: boolean): Subagent[] {
  return showDeeper ? rows : rows.filter((row) => row.depth === 1)
}
