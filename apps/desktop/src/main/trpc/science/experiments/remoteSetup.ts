import { basename } from "node:path"
import { machines } from "@pi-lab/local-db"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { publicProcedure } from "../../trpc"
import { trackerProject } from "./remote/config"
import { hostList, readHosts, saveHosts } from "./remote/hosts"
import { requireExperimentProject } from "./setup"

const projectInput = z.object({ projectId: z.string().min(1) })
export const remoteSetupProcedures = {
  remoteSetup: publicProcedure.input(projectInput).query(async ({ ctx, input }) => {
    const { repoPath } = requireExperimentProject(ctx, input.projectId)
    const aliases = ctx.db
      .select({ host: machines.host })
      .from(machines)
      .where(eq(machines.hidden, false))
      .all()
      .map((row) => row.host)
    const saved = await readHosts(repoPath)
    const external = saved === null ? await trackerProject(repoPath) : null
    const hosts =
      saved ??
      Object.entries(external?.hosts ?? {}).flatMap(([name, host]) =>
        host.ssh
          ? [
              {
                name,
                ssh: host.ssh,
                scheduler: host.scheduler,
                repo: external?.repo ?? basename(repoPath),
                scratch: "",
              },
            ]
          : [],
      )
    return { hosts, aliases, defaultRepo: basename(repoPath) }
  }),
  saveRemoteSetup: publicProcedure
    .input(projectInput.extend({ hosts: hostList }))
    .mutation(async ({ ctx, input }) => {
      const { repoPath } = requireExperimentProject(ctx, input.projectId)
      await saveHosts(repoPath, input.hosts)
    }),
}
