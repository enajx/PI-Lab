import { randomUUID } from "node:crypto"
import { asksUser } from "../../activity/asksUser"
import type {
  Adapter,
  Answer,
  ChildInput,
  Controls,
  Emit,
  Event,
  GoalCommand,
  Message,
  Prompt,
} from "./protocol"

/** One live session. The owner remains connected to the provider across client disconnects. */
export class StructuredSession {
  readonly #adapter: Adapter
  readonly #emit: Emit
  readonly #queue: Message[] = []
  readonly #prompts = new Map<string, Prompt>()
  readonly #answering = new Set<string>()
  readonly #sent = new Map<string, { text: string; receipt: Promise<void> }>()
  readonly #recovered = new Set<string>()
  #turn: string | null = null
  #starting = false
  #finishedDuringStart: string | null = null
  #question: Prompt | null = null
  #closed = false
  #paused = false
  #held = false
  constructor(
    adapter: Adapter,
    emit: Emit,
    private initialContext?: string,
  ) {
    this.#adapter = adapter
    this.#emit = emit
  }

  /** Ask the existing provider connection for a child input channel. */
  async childInput(childId: string, parentId: string): Promise<ChildInput | null> {
    if (this.#closed || !this.#adapter.childInput) return null
    return this.#adapter.childInput(childId, parentId)
  }
  /** A switch is safe only after all outstanding work has finished. */
  state() {
    const plainQuestion =
      !this.#turn && !this.#starting && !this.#closed && !this.#prompts.size ? this.#question : null
    return {
      turnId: this.#turn,
      asksQuestion: !!plainQuestion,
      plainQuestion,
      queued: [...this.#queue],
      prompts: [...this.#prompts.values()],
      closed: this.#closed,
      paused: this.#paused,
      idle:
        !this.#closed &&
        !this.#starting &&
        !this.#turn &&
        !this.#queue.length &&
        !this.#prompts.size &&
        !this.#answering.size,
    }
  }

  /** Consume provider events, including those delivered before a start acknowledgement. */
  receive(event: Event): void {
    if (this.#closed) return
    switch (event.type) {
      case "assistant":
        this.#question = asksUser(event.text)
          ? {
              type: "prompt",
              kind: "question",
              id: randomUUID(),
              title: "Needs your input",
              detail: null,
              options: [],
              questions: [{ id: "reply", text: event.text, options: [] }],
            }
          : null
        break
      case "tool-call":
        this.#question = null
        break
      case "started":
        if (this.#turn === event.turnId) return
        this.#question = null
        this.#turn = event.turnId
        break
      case "ended":
        if (event.reason !== "completed") this.#question = null
        if (this.#starting) this.#finishedDuringStart = event.turnId
        if (this.#turn === event.turnId) this.#turn = null
        break
      case "closed":
        this.#closed = true
        break
      case "prompt": {
        this.#question = null
        // RPC ids can repeat after a restart. A stale card must never approve a new request.
        const prompt = { ...event, id: this.#prompts.get(event.id)?.id ?? randomUUID() }
        this.#prompts.set(event.id, prompt)
        this.#emit(prompt)
        return
      }
      case "resolved": {
        const original = this.#prompts.get(event.id)
        if (!original) return
        this.#prompts.delete(event.id)
        event = { ...event, id: original.id }
        break
      }
    }
    this.#emit(event)
    // Without an unfinished goal there is nothing left to hold messages back for.
    const released =
      this.#held && event.type === "goal" && (!event.goal || event.goal.status === "complete")
    if (released) this.#held = false
    if (released || event.type === "ended" || event.type === "resolved") this.#advance()
  }

  /** Restore the entire queue before starting the continuation, even for an instant reply. */
  async restore(
    receipts: string[],
    messages: Message[],
    continuation: Message | null,
    uncertain: boolean,
    held: boolean,
  ): Promise<void> {
    this.#paused = uncertain
    this.#held = held
    for (const id of receipts) this.#recovered.add(id)
    for (const m of continuation ? [continuation, ...messages] : messages) {
      if (this.#recovered.has(m.id) || this.#sent.has(m.id)) continue
      this.#sent.set(m.id, { text: m.text, receipt: Promise.resolve() })
      this.#queue.push(m)
    }
    this.#publishQueue()
    await this.#dispatch()
  }

  /** Client-generated ids make a retried send safe after reconnect. */
  async send(message: Message, delivery: "queue" | "steer"): Promise<void> {
    if (this.#closed) throw new Error("Agent disconnected")
    if (this.#paused) throw new Error("Check the previous delivery before sending more messages.")
    if (!message.id || !message.text.trim()) throw new Error("Empty message")
    if (this.#recovered.has(message.id)) return
    const previous = this.#sent.get(message.id)
    if (previous !== undefined) {
      if (previous.text !== message.text) throw new Error("Message id reused")
      return previous.receipt
    }
    if (delivery === "steer" && !this.#turn) throw new Error("No active turn to steer")
    this.#held = false
    const receipt = this.#submit(message, delivery)
    this.#sent.set(message.id, { text: message.text, receipt })
    return receipt
  }

  /** Store the reaction under its target, while the provider receives a normal reply. */
  #recordReply(message: Message, at: number): void {
    if (message.reaction) {
      this.#emit({
        type: "reaction",
        id: message.id,
        at,
        target: message.reaction.target,
        emoji: message.text,
      })
    } else {
      this.#emit({ type: "user", ...message, at })
    }
  }

  #reply(message: Message): Message {
    const quote = message.reaction?.quote
    return quote
      ? { id: message.id, text: `${message.text} (in reply to ${JSON.stringify(quote)})` }
      : message
  }

  async #submit(message: Message, delivery: "queue" | "steer"): Promise<void> {
    if (delivery === "steer" && this.#turn) {
      const turn = this.#turn
      await this.#adapter.steer(turn, this.#reply(message))
      this.#recordReply(message, Date.now())
      return
    }
    this.#queue.push(message)
    this.#publishQueue()
    await this.#dispatch()
  }

  #publishQueue(): void {
    this.#emit({ type: "queue", messages: [...this.#queue] })
  }
  #advance(): void {
    void this.#dispatch().catch(() => {
      /* Already reported to every client by dispatch. */
    })
  }
  async #dispatch(): Promise<void> {
    const message = this.#queue[0]
    if (
      !message ||
      this.#closed ||
      this.#paused ||
      this.#held ||
      this.#turn ||
      this.#starting ||
      this.#prompts.size ||
      this.#answering.size
    )
      return
    this.#question = null
    this.#starting = true
    this.#finishedDuringStart = null
    const at = Date.now()
    try {
      this.#recordReply(message, at)
      const reply = this.#reply(message)
      // Context belongs to the provider, not the saved user message or recovery queue.
      // In a /goal message it would become part of the goal, so it waits for the next one.
      const context = reply.text.startsWith("/goal") ? undefined : this.initialContext
      const turnId = await this.#adapter.start(
        context ? { ...reply, text: `${reply.text}\n\n${context}` } : reply,
      )
      if (context) this.initialContext = undefined
      this.#queue.shift()
      this.#publishQueue()
      if (this.#finishedDuringStart !== turnId && !this.#turn)
        this.receive({ type: "started", turnId })
    } catch (error) {
      // The provider might have received it. A reconnect must never send it again.
      this.#paused = true
      this.#emit({
        type: "error",
        message: `Cannot confirm delivery. Check the conversation before continuing. ${String(error)}`,
      })
      throw error
    } finally {
      this.#starting = false
    }
    this.#advance()
  }

  /** The user checked the conversation. Never silently resubmit an uncertain message. */
  async acknowledgeUncertain(id: string): Promise<void> {
    if (!this.#paused || this.#queue[0]?.id !== id) throw new Error("No matching uncertain message")
    this.#queue.shift()
    this.#paused = false
    this.#publishQueue()
    await this.#dispatch()
  }

  async answer(id: string, answer: Answer): Promise<void> {
    // A plain question starts a new turn. A reply from another client closes this card too.
    if (this.state().plainQuestion?.id === id) {
      const text = answer.answers?.reply?.[0]
      if (!text?.trim()) throw new Error("Enter an answer.")
      return this.send({ id, text }, "queue")
    }
    const source = [...this.#prompts].find(([, p]) => p.id === id)
    if (this.#closed || !source || this.#answering.has(id))
      throw new Error("Question no longer open")
    this.#answering.add(id)
    try {
      await this.#adapter.answer(source[0], answer)
      if (this.#prompts.get(source[0])?.id === id) this.receive({ type: "resolved", id: source[0] })
    } finally {
      this.#answering.delete(id)
      this.#advance()
    }
  }

  async interrupt(): Promise<void> {
    if (!this.#turn || this.#closed) throw new Error("No active turn")
    await this.#adapter.interrupt(this.#turn)
  }

  async configure(controls: Controls): Promise<void> {
    if (this.#closed) throw new Error("Agent disconnected")
    await this.#adapter.configure(controls)
  }
  async goal(command: GoalCommand): Promise<void> {
    if (this.#closed || !this.#adapter.goal) throw new Error("Goal Mode unavailable")
    // A waiting message would continue the goal, so it stays in the queue until the user goes on.
    this.#held = command.action === "pause"
    const text = await this.#adapter.goal(command).catch((error: unknown) => {
      this.#held = false
      throw error
    })
    if (!text) {
      if (command.action === "clear") await this.#dispatch()
      return
    }
    if (this.#paused) throw new Error("Check the previous delivery before sending more messages.")
    const message = { id: randomUUID(), text }
    // A waiting message would continue the goal first, so clear and resume go ahead of it.
    if (command.action === "set") this.#queue.push(message)
    else this.#queue.splice(this.#starting ? 1 : 0, 0, message)
    this.#publishQueue()
    if (command.action === "clear" && this.#turn) await this.#adapter.interrupt(this.#turn)
    await this.#dispatch()
  }
  async closeForSwitch(): Promise<void> {
    if (!this.state().idle)
      throw new Error(
        "Switch when the agent is idle and all questions and queued messages are finished.",
      )
    await this.close()
  }
  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    await this.#adapter.close()
  }
}
