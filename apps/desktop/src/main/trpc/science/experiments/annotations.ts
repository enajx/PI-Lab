import { createHash } from "node:crypto"
import { join } from "node:path"
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { publicProcedure } from "../../trpc"
import { experimentInput, sources } from "./panel"
import { readTrackingJson, writeTrackingJson } from "./trackingFiles"

const inputSchema = experimentInput.extend({ id: z.string().min(1) })
const annotation = z.object({
  run: z.string().min(1),
  tags: z.array(z.string().trim().min(1).max(100)).max(64),
  note: z.string().max(16384),
})
const saved = z.object({ experiment: z.string(), runs: z.array(annotation) })
type Annotation = z.infer<typeof annotation>

/** Keep arbitrary experiment names out of file paths. Include the original ID in the file. */
function nameFor(id: string): string {
  return `annotations-${createHash("sha256").update(id).digest("hex")}`
}

/** Reject malformed annotations before saving, so edits cannot erase unreadable files. */
async function readAnnotations(folder: string, id: string): Promise<Annotation[]> {
  const data = await readTrackingJson(folder, nameFor(id))
  if (data === null) return []
  const result = saved.safeParse(data)
  if (!result.success || result.data.experiment !== id)
    throw new Error("Invalid run annotations. Check the file in the results folder.")
  return result.data.runs
}

// Two PI Lab windows may edit different runs in the same file.
let writes = Promise.resolve()

export const annotationsProcedures = {
  annotations: publicProcedure.input(inputSchema).query(async ({ ctx, input }) => {
    const { root, resultsFolder } = await sources(ctx, input)
    return readAnnotations(join(root, resultsFolder), input.id)
  }),
  saveAnnotation: publicProcedure
    .input(inputSchema.extend(annotation.shape))
    .mutation(async ({ ctx, input }) => {
      const { root, resultsFolder, groups } = await sources(ctx, input)
      if (!groups.get(input.id)?.has(input.run))
        throw new TRPCError({ code: "NOT_FOUND", message: "This run no longer exists." })
      const folder = join(root, resultsFolder)
      const pending = writes.then(async () => {
        const current = await readAnnotations(folder, input.id)
        const runs = new Map(current.map((row) => [row.run, row]))
        const tags = [...new Set(input.tags)]
        if (!tags.length && !input.note.trim()) runs.delete(input.run)
        else runs.set(input.run, { run: input.run, tags, note: input.note })
        const updated = [...runs.values()]
        await writeTrackingJson(folder, nameFor(input.id), { experiment: input.id, runs: updated })
        return updated
      })
      // Return any error to the caller while allowing the next edit to proceed.
      writes = pending.then(
        () => undefined,
        () => undefined,
      )
      return pending
    }),
}
