import { readFileSync } from "node:fs"
import { resolveDataDir } from "@pi-lab/local-db/paths"
import { createTRPCClient, createWSClient, wsLink } from "@trpc/client"
import { z } from "zod"
import type { ServerRouter } from "../../main/trpc/serverRouter"
import { triggerSchema } from "../../shared/triggers"
import { proveServerIdentity, readDiscovery, readLocalToken } from "../access"

const text = z.string().trim().min(1)
const draft = z.strictObject({
  projectId: text,
  agentId: text,
  name: text,
  prompt: text,
  timezone: text,
  recurrenceRule: text,
  startAt: z.number().int().optional(),
  executionMode: z.enum(["interactive", "noninteractive"]).optional(),
  trigger: triggerSchema.strict().optional(),
})

/** Read the user's selected local profile and verify its listener before connecting. */
async function endpoint(): Promise<string> {
  const dir = resolveDataDir()
  const server = readDiscovery(dir)
  const token = readLocalToken(dir)
  if (
    !server ||
    !token ||
    !Number.isInteger(server.port) ||
    !(await proveServerIdentity(server.port, token))
  )
    throw Error("Open PI Lab and check PI_LAB_DATA_DIR. No verified local server is running.")
  return `ws://127.0.0.1:${server.port}/trpc?token=${encodeURIComponent(token)}`
}

/** List only the choices needed to create a routine. Leave activation to the user. */
async function main(): Promise<void> {
  const command = process.argv[2]
  if (command !== "list" && command !== "create")
    throw Error("Usage: node routine.mjs list | create < routine.json")
  const input = command === "create" ? draft.parse(JSON.parse(readFileSync(0, "utf8"))) : null
  if (input) new Intl.DateTimeFormat("en", { timeZone: input.timezone })
  setTimeout(() => {
    console.error("PI Lab timed out. Check Routines before retrying.")
    process.exit(1)
  }, 15000)
  // Keep reconnects outside the deadline so a failed mutation cannot be replayed.
  const socket = createWSClient({ url: await endpoint(), retryDelayMs: () => 30000 })
  const client = createTRPCClient<ServerRouter>({ links: [wsLink({ client: socket })] })
  const agents = (await client.agents.list.query())
    .filter((agent) => agent.available)
    .map(({ id, label, oneShot }) => ({ id, label, oneShot }))
  if (!input) {
    const projects = (await client.projects.list.query()).map(({ id, name, repoPath }) => ({
      id,
      name,
      repoPath,
    }))
    console.log(JSON.stringify({ projects, agents }))
  } else {
    const agent = agents.find((agent) => agent.id === input.agentId)
    if (!agent) throw Error("Select an available agent from list.")
    if (input.executionMode === "noninteractive" && !agent.oneShot)
      throw Error("Select an agent with oneShot support.")
    const created = await client.automations.create.mutate({ ...input, enabled: false })
    const { id, name, enabled, scheduleSummary } = created
    console.log(JSON.stringify({ id, name, enabled, scheduleSummary }))
  }
  await socket.close()
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : "Routine request failed.")
    process.exit(1)
  },
)
