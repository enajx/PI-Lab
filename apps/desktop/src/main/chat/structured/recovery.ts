import { randomUUID } from "node:crypto"
import { isPiAgent } from "@pi-lab/shared"
import type Database from "better-sqlite3"
import { openStructured } from "./open"
import type { Controls, Emit, Event, Goal, Launch, Message, Prompt } from "./protocol"
import type { StructuredSession } from "./session"

interface Saved {
  continuationId?: string
  dispatching?: string
  active: boolean
  controls: Controls
  queue: Message[]
  prompts: Prompt[]
  interrupted: Prompt[]
  goal?: Goal | null
}
interface Row {
  agent_id: string
  conversation_id: string
  auth: string
  state: string
}

/** Do not store the environment, credentials or answers. Only the agent can reissue a live request. */
export async function openRecoverable(
  db: Database.Database,
  sessionId: string,
  agentId: Parameters<typeof openStructured>[0],
  launch: Launch,
  record: Emit,
): Promise<StructuredSession> {
  const row = db.prepare("SELECT * FROM structured_sessions WHERE session_id=?").get(sessionId) as
    | Row
    | undefined
  const auth = JSON.stringify([launch.auth, launch.provider, launch.providerUrl])
  if (
    row &&
    (row.agent_id !== agentId ||
      row.auth !== auth ||
      (launch.resume && row.conversation_id !== launch.resume))
  )
    throw Error("Cannot resume with different agent, conversation or billing settings")
  const state: Saved = row
    ? JSON.parse(row.state)
    : { active: false, controls: launch.controls, queue: [], prompts: [], interrupted: [] }
  const resume = row?.conversation_id ?? launch.resume
  let conversation = resume
  const queue = state.queue
  const interrupted = !state.dispatching && (state.active || state.prompts.length > 0)
  if (state.prompts.length) state.interrupted = state.prompts
  state.prompts = []
  // Messages wait behind a goal the user paused. An unfinished turn is continued instead.
  const held = !interrupted && state.goal?.status === "paused"
  const persist =
    db.prepare(`INSERT INTO structured_sessions(session_id,agent_id,conversation_id,auth,state)
 VALUES(?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET state=excluded.state`)
  const receipt = db.prepare(
    "INSERT OR IGNORE INTO structured_receipts(session_id,message_id) VALUES (?,?)",
  )
  const write = db.transaction((event: Event) => {
    switch (event.type) {
      case "conversation":
        if (conversation && conversation !== event.id)
          throw Error("Agent opened a different conversation")
        conversation = event.id
        break
      case "controls":
        state.controls = event.current
        break
      case "goal":
        state.goal = event.goal
        break
      case "queue":
        if (state.dispatching && !event.messages.some((m) => m.id === state.dispatching)) {
          receipt.run(sessionId, state.dispatching)
          delete state.dispatching
        }
        if (state.continuationId && !event.messages.some((m) => m.id === state.continuationId))
          delete state.continuationId
        state.queue = event.messages
        break
      case "reaction":
      case "user":
        if (event.type === "reaction" && event.target.startsWith("user:")) break
        // Until start returns, the message stays in the queue with delivery uncertain.
        if (state.queue[0]?.id === event.id) state.dispatching = event.id
        else receipt.run(sessionId, event.id)
        break
      case "started":
        state.active = true
        break
      case "ended":
        state.active = false
        state.interrupted = []
        break
      case "prompt":
        state.prompts.push(event)
        break
      case "resolved":
        state.prompts = state.prompts.filter((p) => p.id !== event.id)
        break
      default:
        record(event)
        return
    }
    if (conversation) persist.run(sessionId, agentId, conversation, auth, JSON.stringify(state))
    record(event)
  })
  const received = db
    .prepare("SELECT message_id FROM structured_receipts WHERE session_id=?")
    .pluck()
    .all(sessionId) as string[]
  // Pi accepts a missing session id by starting an empty chat. Never send a
  // saved follow-up or a recovery instruction without its original context.
  const expectHistory = Boolean(
    resume &&
      isPiAgent(agentId) &&
      (interrupted ||
        received.length ||
        db
          .prepare("SELECT 1 FROM chats WHERE agent_id=? AND conversation_id=?")
          .get(agentId, resume)),
  )
  const session = await openStructured(
    agentId,
    { ...launch, controls: state.controls, resume, goal: state.goal, expectHistory },
    write,
  )
  const continuation =
    interrupted && !queue.some((m) => m.id === state.continuationId)
      ? {
          id: randomUUID(),
          text: [
            "PI Lab restarted during your previous turn. Check which actions already finished or are still running before continuing. Do not repeat completed actions.",
            state.interrupted.length
              ? "A question or permission request was unanswered. A shutdown denial is not a user decision. Ask again if you still need an answer. Never assume approval."
              : "",
            "Continue the unfinished task.",
          ]
            .filter(Boolean)
            .join(" "),
        }
      : null
  if (continuation) state.continuationId = continuation.id
  await session
    .restore(received, queue, continuation, !!state.dispatching, held)
    .catch(async (error) => {
      if (session.state().paused) return
      await session.close()
      throw error
    })
  return session
}
