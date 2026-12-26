import { zoteroContext } from "../../agents/zoteroContext"
import { openAgy } from "./acp"
import { openClaude } from "./claude"
import { openCodex } from "./codex"
import { openOmp, openPi } from "./pi"
import type { Emit, Event, Launch } from "./protocol"
import { StructuredSession } from "./session"

const providers = {
  codex: openCodex,
  "claude-code": openClaude,
  gemini: openAgy,
  pi: openPi,
  omp: openOmp,
}

/** Only agents with an adapter can start or resume structured chats. */
export function isStructuredAgent(id: string): id is keyof typeof providers {
  return Object.hasOwn(providers, id)
}

/** Open a provider with the server's resolved CLI, working directory and launch environment. */
export async function openStructured(
  agentId: keyof typeof providers,
  launch: Launch,
  emit: Emit,
): Promise<StructuredSession> {
  const initial: Event[] = []
  let session: StructuredSession | undefined
  const adapter = await providers[agentId](launch, (event) => {
    if (session) session.receive(event)
    else initial.push(event)
  })
  const index = launch.env.PI_LAB_ZOTERO_INDEX
  session = new StructuredSession(
    adapter,
    emit,
    index && agentId !== "claude-code" ? zoteroContext(index) : undefined,
  )
  try {
    for (const event of initial) session.receive(event)
    return session
  } catch (error) {
    await session.close()
    throw error
  }
}
