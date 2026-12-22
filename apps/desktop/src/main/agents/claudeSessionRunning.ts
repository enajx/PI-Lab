import { execFile } from "node:child_process"
import { getAgentSettingsOrDefaults } from "@pi-lab/local-db"
import { getAgent } from "@pi-lab/shared"
import { createSetupProbe } from "../setup/probe"
import type { AppContext } from "../trpc/context"

const listActive = createSetupProbe(execFile, 2500)

/**
 * Ask the same Claude installation that will resume the chat. Older versions
 * may have no active-session list. In that case the dialog's warning applies.
 * Never send the names or folders of other sessions to the client.
 */
export async function activeClaudeSessions(ctx: AppContext): Promise<Set<string> | null> {
  const id = "claude-code"
  const override = getAgentSettingsOrDefaults(ctx.db).executableOverrides[id]?.trim()
  const candidate = override || getAgent(id, ctx.agentCatalog)?.command
  const command = candidate ? await ctx.resolveAgentExecutable(candidate) : null
  if (!command) return null
  const result = await listActive({
    command,
    args: ["agents", "--json"],
    env: await ctx.getAgentLaunchEnvironment(),
  })
  if (result.code !== 0) return null
  const sessions: unknown = await Promise.resolve(result.stdout)
    .then((text) => JSON.parse(text))
    .catch(() => null)
  if (!Array.isArray(sessions)) return null
  return new Set(
    sessions.flatMap((row) =>
      typeof row?.sessionId === "string" ? [row.sessionId as string] : [],
    ),
  )
}

/** Continue checks one conversation, while clean up asks the CLI once for the whole batch. */
export async function claudeSessionRunning(
  ctx: AppContext,
  conversationId: string,
): Promise<boolean | null> {
  return (await activeClaudeSessions(ctx))?.has(conversationId) ?? null
}
