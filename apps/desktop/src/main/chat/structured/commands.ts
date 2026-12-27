import { z } from "zod"

import { isReactionEmoji } from "../../../shared/chatReactions"

const key = z.string().min(1)
export const commandSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("react"),
    id: key.max(200),
    target: key,
    emoji: key.refine(isReactionEmoji, "Choose a single emoji"),
  }),
  z.object({
    type: z.literal("send"),
    message: z.object({ id: key.max(200), text: key }),
    delivery: z.enum(["queue", "steer"]),
  }),
  z.object({ type: z.literal("interrupt") }),
  z.object({ type: z.literal("acknowledge"), id: key }),
  z.object({
    type: z.literal("answer"),
    id: key,
    answer: z.object({
      choice: key.optional(),
      answers: z.record(z.string(), z.array(z.string())).optional(),
      feedback: z.string().optional(),
    }),
  }),
  z.object({
    type: z.literal("configure"),
    controls: z.object({ model: key.optional(), mode: key.optional(), permission: key.optional() }),
  }),
  z.object({
    type: z.literal("goal"),
    command: z.union([
      z.object({
        action: z.literal("set"),
        objective: key.max(4000),
        tokenBudget: z.number().int().positive().optional(),
      }),
      z.object({ action: z.enum(["pause", "resume", "clear"]) }),
    ]),
  }),
])
