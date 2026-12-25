import { join } from "node:path"
import { automations } from "@pi-lab/local-db"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { checkIntervalSchema, sources } from "../../../shared/triggers"
import {
  decide,
  forget,
  initializeSource,
  setCheckInterval,
  setCollections,
  setPermission,
  settings,
  states,
} from "../../automations/triggers"
import { publicProcedure } from "../trpc"

const id = z.string().min(1)
const limit = z.number().int().positive().max(100000)
export const triggerProcedures = {
  triggerSettings: publicProcedure.query(({ ctx }) => ({
    ...settings(ctx.db),
    registrationSkill: ctx.bundledSkillsDir
      ? join(ctx.bundledSkillsDir, "register-experiment", "SKILL.md")
      : null,
  })),
  triggerState: publicProcedure.query(({ ctx }) => states(ctx.db)),
  setCheckInterval: publicProcedure
    .input(z.object({ id, intervalMinutes: checkIntervalSchema }))
    .mutation(({ ctx, input }) => {
      setCheckInterval(ctx.db, input.id, input.intervalMinutes)
      return { ok: true }
    }),
  setPermission: publicProcedure
    .input(z.object({ source: z.enum(sources), allowed: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const wasAllowed = settings(ctx.db).permissions[input.source]
      setPermission(ctx.db, input.source, input.allowed)
      if (input.allowed && !wasAllowed) await initializeSource(ctx, input.source)
      return { ok: true }
    }),
  setCollections: publicProcedure
    .input(z.object({ projectId: id, collections: z.array(z.string().regex(/^[a-zA-Z0-9]+$/)) }))
    .mutation(async ({ ctx, input }) => {
      const before = new Set(settings(ctx.db).collections[input.projectId])
      const after = new Set(input.collections)
      const keys = new Set(
        [...before, ...after].filter((key) => before.has(key) !== after.has(key)),
      )
      setCollections(ctx.db, input.projectId, input.collections)
      await initializeSource(ctx, "zotero", { projectId: input.projectId, keys })
      return { ok: true }
    }),
  decide: publicProcedure
    .input(
      z.object({ id, run: z.boolean(), remember: z.boolean(), maxEvents: limit, maxHours: limit }),
    )
    .mutation(async ({ ctx, input }) => {
      const automation = ctx.db.select().from(automations).where(eq(automations.id, input.id)).get()
      if (!automation) throw Error("Routine not found.")
      await decide(ctx, automation, input)
      return { ok: true }
    }),
  forget: publicProcedure.input(z.object({ id })).mutation(({ ctx, input }) => {
    forget(ctx.db, input.id)
    return { ok: true }
  }),
}
