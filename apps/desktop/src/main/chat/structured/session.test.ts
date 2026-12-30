import { expect, test } from "vitest"
import type { Adapter, Event } from "./protocol"
import { StructuredSession } from "./session"

test("a queued turn waits for completion and outstanding answers, even with repeated client sends", async () => {
  const sent: string[] = []
  const events: Event[] = []
  const adapter: Adapter = {
    start: async (m) => {
      sent.push(m.text)
      return m.id
    },
    steer: async (id, m) => {
      sent.push(id + m.text)
    },
    interrupt: async (id) => {
      sent.push(`stop${id}`)
    },
    answer: async (id) => {
      sent.push(`answer${id}`)
    },
    configure: async () => {},
    close: async () => {},
  }
  const session = new StructuredSession(adapter, (event) => events.push(event))
  await session.send({ id: "1", text: "first" }, "queue")
  await session.send({ id: "2", text: "next" }, "queue")
  await session.send({ id: "2", text: "next" }, "queue")
  await session.send({ id: "3", text: "edit" }, "steer")
  await session.interrupt()
  session.receive({
    type: "prompt",
    id: "0",
    kind: "plan",
    title: "Plan",
    detail: "write tests",
    options: [{ id: "yes", label: "Approve" }],
  })
  session.receive({ type: "ended", turnId: "1", reason: "interrupted" })
  expect(sent).toEqual(["first", "1edit", "stop1"])
  const card = session.state().prompts[0]
  if (!card) throw Error("Missing plan")
  await session.answer(card.id, { choice: "yes" })
  await expect.poll(() => sent).toEqual(["first", "1edit", "stop1", "answer0", "next"])
  await expect(session.answer(card.id, { choice: "yes" })).rejects.toThrow()
  expect(session.state().turnId).toBe("2")
  expect(events.filter((e) => e.type === "user")).toHaveLength(3)
})

test("an immediate provider reply follows its user message and a completed turn stays idle", async () => {
  const events: Event[] = []
  const session = new StructuredSession(
    {
      async start(m) {
        session.receive({ type: "started", turnId: m.id })
        session.receive({ type: "assistant", id: "r", text: "reply", at: 1 })
        session.receive({ type: "ended", turnId: m.id, reason: "completed" })
        return m.id
      },
      async steer() {},
      async interrupt() {},
      async answer() {},
      async configure() {},
      async close() {},
    },
    (e) => events.push(e),
  )
  await session.send({ id: "u", text: "hello" }, "queue")
  expect(
    events.filter((e) => e.type === "user" || e.type === "assistant").map((e) => e.type),
  ).toEqual(["user", "assistant"])
  expect(session.state().idle).toBe(true)
})

test("a failed steer cannot become a false success on retry", async () => {
  const session = new StructuredSession(
    {
      async start(m) {
        return m.id
      },
      async steer() {
        throw Error("Cannot confirm steer")
      },
      async interrupt() {},
      async answer() {},
      async configure() {},
      async close() {},
    },
    () => {},
  )
  await session.send({ id: "u", text: "first" }, "queue")
  for (let attempt = 0; attempt < 2; attempt++)
    await expect(session.send({ id: "s", text: "edit" }, "steer")).rejects.toThrow(
      /Cannot confirm steer/,
    )
})

test("uncertain delivery stops further sends until acknowledged without repeating the turn", async () => {
  const events: Event[] = []
  let starts = 0
  const session = new StructuredSession(
    {
      async start(m) {
        if (++starts === 1) throw Error("lost acknowledgement")
        return m.id
      },
      async steer() {},
      async interrupt() {},
      async answer() {},
      async configure() {},
      async close() {},
    },
    (e) => events.push(e),
  )
  await expect(session.send({ id: "u", text: "first" }, "queue")).rejects.toThrow(/lost/)
  await expect(session.send({ id: "v", text: "next" }, "queue")).rejects.toThrow(/delivery/)
  expect(events).toContainEqual(
    expect.objectContaining({ type: "error", message: expect.stringContaining("lost") }),
  )
  await session.acknowledgeUncertain("u")
  await session.send({ id: "v", text: "next" }, "queue")
  expect(starts).toBe(2)
  expect(session.state().turnId).toBe("v")
})

test("a previous connection cannot approve a new request with a reused provider id", async () => {
  const approvals: string[] = []
  const provider: Adapter = {
    async start(m) {
      return m.id
    },
    async steer() {},
    async interrupt() {},
    async configure() {},
    async close() {},
    async answer(id) {
      approvals.push(id)
    },
  }
  const prompt = {
    type: "prompt",
    kind: "permission",
    id: "0",
    options: [{ id: "yes", label: "Approve" }],
    title: "Allow?",
    detail: null,
  } as const
  const first = new StructuredSession(provider, () => {})
  const second = new StructuredSession(provider, () => {})
  for (const session of [first, second])
    session.receive({ ...prompt, options: [...prompt.options] })
  const old = first.state().prompts[0]
  const fresh = second.state().prompts[0]
  if (!old || !fresh) throw Error("Missing question")
  await expect(second.answer(old.id, { choice: "yes" })).rejects.toThrow()
  await second.answer(fresh.id, { choice: "yes" })
  expect(approvals).toEqual(["0"])
})

test("a structured plain text reply only asks for input at the end of its turn", async () => {
  const session = new StructuredSession(
    {
      async start(m) {
        return m.id
      },
      async steer() {},
      async interrupt() {},
      async answer() {},
      async configure() {},
      async close() {},
    },
    () => {},
  )
  await session.send({ id: "a", text: "check" }, "queue")
  session.receive({ type: "assistant", id: "r", text: "Is the plot ready?", at: 1 })
  expect(session.state().asksQuestion).toBe(false)
  session.receive({ type: "ended", turnId: "a", reason: "completed" })
  expect(session.state().asksQuestion).toBe(true)
  await session.send({ id: "b", text: "yes" }, "queue")
  expect(session.state().asksQuestion).toBe(false)
  session.receive({ type: "ended", turnId: "b", reason: "completed" })
  expect(session.state().asksQuestion).toBe(false)
})

test("goal commands sent as messages keep their place in the queue", async () => {
  const sent: string[] = []
  const adapter: Adapter = {
    start: async (m) => {
      sent.push(m.text)
      return m.id
    },
    async steer() {},
    interrupt: async (id) => {
      sent.push("interrupt")
      session.receive({ type: "ended", turnId: id, reason: "interrupted" })
    },
    async answer() {},
    async configure() {},
    async close() {},
    goal: async (command) => {
      if (command.action === "pause") return undefined
      return command.action === "set" ? `/goal ${command.objective}` : `/goal ${command.action}`
    },
  }
  const session = new StructuredSession(adapter, () => {}, "Context")
  await session.goal({ action: "set", objective: "tests pass" })
  await session.send({ id: "1", text: "waiting" }, "queue")
  await session.goal({ action: "set", objective: "docs are ready" })
  expect(session.state().queued.map((m) => m.text)).toEqual(["waiting", "/goal docs are ready"])
  await session.goal({ action: "clear" })
  await expect.poll(() => sent).toEqual(["/goal tests pass", "interrupt", "/goal clear"])
  const turnId = session.state().turnId
  if (!turnId) throw Error("Missing turn")
  session.receive({ type: "ended", turnId, reason: "completed" })
  // Launch context would become part of the goal, so the next normal message carries it.
  await expect.poll(() => sent.at(-1)).toBe("waiting\n\nContext")
})

test("pausing a goal holds waiting messages until the user goes on", async () => {
  const sent: string[] = []
  const session = new StructuredSession(
    {
      start: async (m) => {
        sent.push(m.text)
        return m.id
      },
      async steer() {},
      async interrupt() {},
      async answer() {},
      async configure() {},
      async close() {},
      goal: async (command) => {
        if (command.action === "pause") {
          session.receive({ type: "ended", turnId: "1", reason: "interrupted" })
          return undefined
        }
        return `/goal ${command.action}`
      },
    },
    () => {},
  )
  const end = () => {
    const turnId = session.state().turnId
    if (turnId) session.receive({ type: "ended", turnId, reason: "completed" })
  }
  await session.send({ id: "1", text: "/goal demo" }, "queue")
  await session.send({ id: "2", text: "waiting" }, "queue")
  await session.goal({ action: "pause" })
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(sent).toEqual(["/goal demo"])
  expect(session.state().queued.map((m) => m.text)).toEqual(["waiting"])
  await session.goal({ action: "resume" })
  await expect.poll(() => sent).toEqual(["/goal demo", "/goal resume"])
  end()
  await expect.poll(() => sent.at(-1)).toBe("waiting")
})

test("a held message goes on when the paused goal turns out to be met", async () => {
  const sent: string[] = []
  const session = new StructuredSession(
    {
      start: async (m) => {
        sent.push(m.text)
        return m.id
      },
      async steer() {},
      async interrupt() {},
      async answer() {},
      async configure() {},
      async close() {},
      goal: async () => undefined,
    },
    () => {},
  )
  await session.send({ id: "1", text: "/goal demo" }, "queue")
  await session.send({ id: "2", text: "waiting" }, "queue")
  await session.goal({ action: "pause" })
  session.receive({ type: "goal", goal: { objective: "demo", status: "complete" } })
  session.receive({ type: "ended", turnId: "1", reason: "completed" })
  await expect.poll(() => sent).toEqual(["/goal demo", "waiting"])
})
