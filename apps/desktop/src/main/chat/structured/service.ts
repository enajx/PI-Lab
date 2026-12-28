import { randomUUID } from "node:crypto"
import type Database from "better-sqlite3"
import type { z } from "zod"
import { recentModel } from "../../../shared/chatModels"
import { isReactionEmoji } from "../../../shared/chatReactions"
import { currentModels } from "../../agents/currentModels"
import type { ChatOrigin } from "../chatStore"
import type { commandSchema } from "./commands"
import { Journal, type JournalPage } from "./journal"
import type { ChildInput, Event, Goal, Launch, Message, PlanLimits, Prompt } from "./protocol"
import { openRecoverable } from "./recovery"
import type { StructuredSession } from "./session"

type Agent = Parameters<typeof openRecoverable>[2]
type Origin = Pick<
  ChatOrigin,
  "projectId" | "projectPath" | "taskId" | "workingDir" | "taskRelPath" | "limitToolOutput"
>
type ControlsEvent = Extract<Event, { type: "controls" }>
export interface Update {
  agentId: Agent
  page: JournalPage
  controls: ControlsEvent
  goal: Goal | null
  limits?: PlanLimits
  working: boolean
  closed: boolean
  prompts: Prompt[]
  plainQuestion: Prompt | null
  queued: Message[]
  interrupted: Prompt[]
  error: string | null
  uncertain: string | null
}
interface Entry {
  conversationId: string
  session: StructuredSession
  journal: Journal
  changes: Set<() => void>
  status: Pick<Update, "agentId" | "controls" | "goal" | "limits" | "error" | "interrupted">
}

/** One owner per server. Clients only see journal rows and current state, never launch credentials. */
export class StructuredChats {
  readonly #entries = new Map<string, Entry>()
  readonly #opening = new Set<string>()
  constructor(
    private readonly db: Database.Database,
    private readonly changed: (id: string, state: ReturnType<StructuredSession["state"]>) => void,
    private readonly markEnd?: (id: string, agent: string, conversationId: string) => Promise<void>,
  ) {}
  has(id: string): boolean {
    const entry = this.#entries.get(id)
    return !!entry && !entry.session.state().closed
  }
  get size(): number {
    return this.#entries.size
  }
  #entry(id: string): Entry {
    const entry = this.#entries.get(id)
    if (!entry) throw Error("Structured chat is unavailable")
    return entry
  }
  async open(id: string, agentId: Agent, launch: Launch, origin: Origin): Promise<string> {
    if (this.#opening.has(id) || this.#entries.has(id)) throw Error("Session already running")
    this.#opening.add(id)
    const status: Entry["status"] = {
      agentId,
      controls: { type: "controls", current: launch.controls },
      goal: null,
      error: null,
      interrupted: [],
    }
    let conversationId = ""
    let journal: Journal | undefined
    let scheduled = false
    const notify = () => {
      scheduled = false
      const entry = this.#entries.get(id)
      if (!entry) return
      this.changed(id, entry.session.state())
      for (const listener of entry.changes) listener()
    }
    const record = (event: Event) => {
      if (event.type === "conversation") {
        conversationId = event.id
        journal = new Journal(this.db, {
          ...origin,
          conversationId,
          agentId,
          sessionId: id,
          source: "pi-lab",
          sourceApp: null,
          transcriptPath: "",
        })
      }
      journal?.record(event)
      switch (event.type) {
        case "controls":
          status.controls = { ...status.controls, ...event }
          if (event.models && launch.auth !== "other-provider")
            status.controls.models = currentModels(agentId, event.models)
          break
        case "limits":
          status.limits = { ...status.limits, ...event.limits }
          break
        case "goal":
          status.goal = event.goal
          break
        case "closed":
        case "error":
          status.error = event.message
          break
        case "ended":
          status.interrupted = []
          if (event.reason === "failed") status.error = event.error ?? "Turn failed"
          break
        case "started":
          status.error = null
          break
      }
      if (!scheduled) {
        scheduled = true
        queueMicrotask(notify)
      }
    }
    try {
      const react = (emoji: string): void => {
        if (!journal || !isReactionEmoji(emoji))
          throw Error("Choose a single emoji for this conversation")
        record({
          type: "reaction",
          id: randomUUID(),
          target: journal.latestUser(),
          emoji,
          at: Date.now(),
        })
      }
      const session = await openRecoverable(
        this.db,
        id,
        agentId,
        launch.agentChatReactions ? { ...launch, react } : launch,
        record,
      )
      if (!journal) {
        await session.close()
        throw Error("No conversation id from provider")
      }
      // Some CLIs only provide their model catalog once the session is open.
      const { current, models } = status.controls
      if (
        models?.length &&
        !launch.resume &&
        !launch.controls.model &&
        !current.model &&
        launch.auth !== "other-provider"
      ) {
        const model = recentModel(agentId, models)
        if (model) {
          await session.configure({ model }).catch((error: unknown) => {
            status.error = error instanceof Error ? error.message : String(error)
          })
        }
      }
      const persisted = this.db
        .prepare("SELECT state FROM structured_sessions WHERE session_id=?")
        .pluck()
        .get(id) as string
      status.interrupted = JSON.parse(persisted).interrupted
      this.#entries.set(id, { conversationId, session, journal, changes: new Set(), status })
      return conversationId
    } finally {
      this.#opening.delete(id)
    }
  }
  /** Keep the parent conversation and the child in the same live session. */
  async childInput(
    id: string,
    root: string,
    childId: string,
    parentId: string,
  ): Promise<ChildInput | null> {
    const entry = this.#entries.get(id)
    if (!entry || entry.conversationId !== root || entry.status.agentId !== "codex") return null
    return entry.session.childInput(childId, parentId)
  }
  /** Identify waiting children without reading any chat history. */
  pendingChildren(id: string): Set<string> | undefined {
    const state = this.#entries.get(id)?.session.state()
    if (!state || state.closed) return undefined
    return new Set(state.prompts.flatMap((prompt) => prompt.childConversationId ?? []))
  }
  read(id: string, cursor: number | null): Update {
    const { status, session, journal } = this.#entry(id)
    const state = session.state()
    return {
      ...status,
      page: journal.read(cursor),
      working: !!state.turnId,
      closed: state.closed,
      prompts: state.prompts,
      plainQuestion: state.plainQuestion,
      queued: state.queued,
      uncertain: state.paused ? (state.queued[0]?.id ?? null) : null,
    }
  }
  subscribe(id: string, cursor: number | null, send: (update: Update) => void): () => void {
    const entry = this.#entry(id)
    let after = cursor
    const push = () => {
      const update = this.read(id, after)
      send(update)
      after = update.page.cursor
    }
    push()
    entry.changes.add(push)
    return () => entry.changes.delete(push)
  }
  async command(id: string, command: z.infer<typeof commandSchema>): Promise<void> {
    const { session, journal } = this.#entry(id)
    switch (command.type) {
      case "react": {
        const reaction = journal.replyTo(command.target)
        return session.send(
          { id: command.id, text: command.emoji, reaction },
          session.state().turnId ? "steer" : "queue",
        )
      }
      case "send":
        return session.send(command.message, command.delivery)
      case "answer":
        return session.answer(command.id, command.answer)
      case "configure":
        return session.configure(command.controls)
      case "goal":
        return session.goal(command.command)
      case "interrupt":
        return session.interrupt()
      case "acknowledge":
        return session.acknowledgeUncertain(command.id)
    }
  }
  /** Explicit close forgets recovery state. Server shutdown leaves it in place. */
  async finish(id: string, switching: boolean): Promise<void> {
    const entry = this.#entries.get(id)
    if (!entry) {
      if (switching) throw Error("Cannot switch an unavailable agent")
      const saved = this.db
        .prepare("SELECT agent_id,conversation_id FROM structured_sessions WHERE session_id=?")
        .get(id) as { agent_id: string; conversation_id: string } | undefined
      if (!saved || this.#opening.has(id)) throw Error("Structured chat is unavailable")
      await this.markEnd?.(id, saved.agent_id, saved.conversation_id)
      this.db.prepare("DELETE FROM structured_sessions WHERE session_id=?").run(id)
      return
    }
    if (switching) await entry.session.closeForSwitch()
    else await entry.session.close()
    await this.markEnd?.(id, entry.status.agentId, entry.conversationId)
    this.db.prepare("DELETE FROM structured_sessions WHERE session_id=?").run(id)
    for (const listener of entry.changes) listener()
    this.#entries.delete(id)
  }
  /** A user stop differs from a server restart. */
  async stopAll(): Promise<void> {
    for (const id of this.#entries.keys()) {
      const session = this.#entry(id).session
      await session.close()
      this.changed(id, session.state())
    }
    const ids = this.db
      .prepare("SELECT session_id FROM structured_sessions")
      .pluck()
      .all() as string[]
    await Promise.all(ids.map((id) => this.finish(id, false)))
  }
  async shutdown(): Promise<void> {
    await Promise.all([...this.#entries.values()].map((e) => e.session.close()))
    this.#entries.clear()
  }
}
