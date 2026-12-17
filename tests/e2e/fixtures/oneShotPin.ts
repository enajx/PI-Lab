import { chmod, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { connectServer } from "./serverClient"

const here = dirname(fileURLToPath(import.meta.url))

/**
 * Pin Claude Code, as the default agent, to a stand-in in the test app whose
 * data folder is `dataDir`, so one-shot runs (the spec check a TODO view starts,
 * reviewer runs) print a fixed verdict (taskOneShotStandIn.cjs) and no real
 * agent CLI runs. Call it once the app is ready, before a TODO view opens.
 */
export async function pinOneShotStandIn(dataDir: string): Promise<void> {
  const standIn = join(dataDir, "one-shot-stand-in")
  await writeFile(
    standIn,
    [
      "#!/bin/sh",
      `exec '${process.execPath}' '${join(here, "taskOneShotStandIn.cjs")}' "$@"`,
      "",
    ].join("\n"),
  )
  await chmod(standIn, 0o755)
  const server = connectServer(dataDir)
  await server.client.settings.updateAgents.mutate({
    executableOverrides: { "claude-code": standIn },
    defaultAgentId: "claude-code",
  })
  server.close()
}
