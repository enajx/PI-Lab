import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { GraphScene } from "./GraphScene"
import type { AgentState, GraphNode, GraphProject } from "./graphModel"
import { stubCanvas } from "./testCanvas"

const NOW = Date.UTC(2026, 5, 15)
const open = { kind: "project", projectId: "p" } as const
function node(id: string, kind: GraphNode["kind"], parentId: string | null, state: AgentState) {
  const agent = { stateKnown: true, agentId: "codex", agentLabel: "Codex", open }
  return { id, kind, name: id, parentId, linkIds: [], state, ...agent } satisfies GraphNode
}
/** One project with one agent, and optionally past sessions. */
function graph(state: AgentState, past: number): GraphProject[] {
  const nodes = [node("hub", "project", null, "idle"), node("agent", "live", "hub", state)]
  const chat = { projectId: "p", agentId: "codex", agentLabel: "Codex", savedSize: 1 }
  return [
    {
      id: "p",
      name: "Sample",
      nodes,
      past: Array.from({ length: past }, (_, i) => {
        const row = { chatId: `${i}`, title: `Chat ${i}`, lastActivity: NOW - i * 3_600_000 }
        const { title: name, lastActivity } = row
        return {
          id: `past:${i}`,
          name,
          agentLabel: "Codex",
          lastActivity,
          chat: { ...chat, ...row },
        }
      }),
    },
  ]
}

let canvas: ReturnType<typeof stubCanvas>
let scene: GraphScene
let still: HTMLCanvasElement
let moving: HTMLCanvasElement
const on = { onHover: vi.fn(), onChoose: vi.fn(), onOpen: vi.fn() }
let hidden = false

function start(preview: boolean): void {
  const host = document.createElement("div")
  still = document.createElement("canvas")
  moving = document.createElement("canvas")
  moving.setPointerCapture = () => {}
  scene = new GraphScene(host, still, preview ? null : moving, on)
}
/** Frames each layer draws in `ms`. */
function frames(ms: number): [still: number, moving: number] {
  const before = [canvas.of(still).frames, canvas.of(moving).frames] as const
  vi.advanceTimersByTime(ms)
  return [canvas.of(still).frames - before[0], canvas.of(moving).frames - before[1]]
}
function pointer(type: string, x: number, y: number): void {
  moving.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, button: 0 }))
}
function setHidden(value: boolean): void {
  hidden = value
  document.dispatchEvent(new Event("visibilitychange"))
}

beforeEach(() => {
  vi.useFakeTimers()
  hidden = false
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden)
  for (const spy of Object.values(on)) spy.mockReset()
  canvas = stubCanvas()
})
afterEach(() => {
  scene.destroy()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test("while an agent works, only the moving layer is redrawn, at most 40 times a second", () => {
  start(false)
  scene.setGraph(graph("working", 50), NOW)
  vi.advanceTimersByTime(2000)
  const [stillFrames, movingFrames] = frames(1000)
  expect(stillFrames).toBe(0)
  expect(movingFrames).toBeGreaterThan(15)
  expect(movingFrames).toBeLessThanOrEqual(40)
})

test("nothing is drawn when no agent works", () => {
  start(false)
  scene.setGraph(graph("working", 5), NOW)
  vi.advanceTimersByTime(2000)
  scene.setGraph(graph("idle", 5), NOW)
  vi.advanceTimersByTime(5000)
  expect(frames(3000)).toEqual([0, 0])
  expect(vi.getTimerCount()).toBe(0)
  scene.setGraph(graph("working", 5), NOW)
  expect(frames(1000)[1]).toBeGreaterThan(15)
})

test("a hidden window stops everything, and showing it starts again", () => {
  start(false)
  scene.setGraph(graph("working", 5), NOW)
  vi.advanceTimersByTime(2000)
  setHidden(true)
  expect(vi.getTimerCount()).toBe(0)
  scene.setGraph(graph("working", 9), NOW)
  expect(frames(3000)).toEqual([0, 0])
  setHidden(false)
  expect(frames(1000)[1]).toBeGreaterThan(15)
})

test("closing the graph leaves no timer, frame or listener", () => {
  const added = vi.spyOn(document, "addEventListener")
  const removed = vi.spyOn(document, "removeEventListener")
  start(false)
  scene.setGraph(graph("working", 5), NOW)
  vi.advanceTimersByTime(500)
  scene.destroy()
  expect(vi.getTimerCount()).toBe(0)
  expect(frames(3000)).toEqual([0, 0])
  expect(removed).toHaveBeenCalledTimes(added.mock.calls.length)
  document.documentElement.style.setProperty("--background", "#000000")
  setHidden(false)
  expect(frames(1000)).toEqual([0, 0])
})

test("the small preview draws once per change and never moves by itself", () => {
  start(true)
  scene.setGraph(graph("working", 5), NOW)
  vi.advanceTimersByTime(100)
  expect(frames(3000)).toEqual([0, 0])
  scene.setGraph(graph("waiting", 5), NOW)
  expect(frames(1000)[0]).toBe(1)
})

test("a click chooses an agent, a second click opens it, and empty space clears it", () => {
  start(false)
  scene.setGraph(graph("idle", 0), NOW)
  vi.advanceTimersByTime(3000)
  scene.chooseId("agent")
  vi.advanceTimersByTime(3000)
  // The chosen agent is now in the middle of the 1000 by 700 view.
  pointer("pointerdown", 500, 350)
  pointer("pointerup", 500, 350)
  expect(on.onChoose).toHaveBeenLastCalledWith("agent")
  expect(on.onOpen).not.toHaveBeenCalled()
  vi.advanceTimersByTime(150)
  pointer("pointerdown", 500, 350)
  pointer("pointerup", 500, 350)
  expect(on.onOpen).toHaveBeenCalledExactlyOnceWith("agent")
  vi.advanceTimersByTime(1000)
  pointer("pointerdown", 20, 20)
  pointer("pointerup", 20, 20)
  expect(on.onChoose).toHaveBeenLastCalledWith(null)
})

test("a dragged agent follows the pointer and the graph comes to rest", () => {
  start(false)
  scene.setGraph(graph("idle", 0), NOW)
  vi.advanceTimersByTime(3000)
  scene.chooseId("agent")
  vi.advanceTimersByTime(3000)
  pointer("pointerdown", 500, 350)
  for (const step of [20, 40, 60]) {
    pointer("pointermove", 500 + step, 350)
    vi.advanceTimersByTime(300)
  }
  on.onHover.mockClear()
  pointer("pointerup", 560, 350)
  pointer("pointermove", 900, 40)
  pointer("pointermove", 560, 350)
  expect(on.onHover).toHaveBeenLastCalledWith("agent")
  expect(on.onOpen).not.toHaveBeenCalled()
  vi.advanceTimersByTime(8000)
  expect(frames(1000)).toEqual([0, 0])
})

test("a chosen agent that ends is cleared, and only project names are written", () => {
  start(false)
  scene.setGraph(graph("idle", 0), NOW)
  vi.advanceTimersByTime(2000)
  expect(canvas.of(moving).names).toEqual(["Sample"])
  scene.chooseId("agent")
  const [project] = graph("idle", 0)
  if (!project) throw new Error("No project")
  scene.setGraph([{ ...project, nodes: project.nodes.slice(0, 1) }], NOW)
  expect(on.onChoose).toHaveBeenLastCalledWith(null)
})

/** Where the box of a node is on the screen. */
function placeOf(id: string): [x: number, y: number] {
  const tip = document.createElement("div")
  scene.hoverId(null)
  scene.hoverId(id)
  scene.setFollowers(null, tip)
  const [x, y] = [...tip.style.transform.matchAll(/-?\d+/g)].map(Number)
  if (x === undefined || y === undefined) throw new Error(`No place for ${id}`)
  return [x, y]
}
/** The same project after a second agent starts. */
function withNewAgent(): GraphProject[] {
  return graph("idle", 0).map((project) => ({
    ...project,
    nodes: [...project.nodes, node("second", "live", "hub", "idle")],
  }))
}

test("the card of a past session stays with its dot when the project changes", () => {
  start(false)
  scene.setGraph(graph("idle", 30), NOW)
  vi.advanceTimersByTime(2000)
  scene.chooseId("past:1")
  vi.advanceTimersByTime(2000)
  const card = document.createElement("div")
  // A newer session takes the first place and moves the others.
  const [project] = graph("idle", 30)
  const first = project?.past[0]
  if (!project || !first) throw new Error("No past session")
  scene.setGraph([{ ...project, past: [{ ...first, id: "past:new" }, ...project.past] }], NOW)
  vi.advanceTimersByTime(2000)
  scene.setFollowers(card, null)
  const [x, y] = placeOf("past:1")
  expect(card.style.transform).toBe(`translate(${x}px, ${y}px)`)
})

test("a change during a drag ends the drag without moving the view", () => {
  start(false)
  scene.setGraph(graph("idle", 0), NOW)
  vi.advanceTimersByTime(2000)
  scene.chooseId("agent")
  vi.advanceTimersByTime(2000)
  pointer("pointerdown", 500, 350)
  pointer("pointermove", 560, 390)
  pointer("pointermove", 620, 430)
  vi.advanceTimersByTime(200)
  const before = placeOf("hub")
  scene.setGraph(withNewAgent(), NOW)
  pointer("pointermove", 625, 435)
  vi.advanceTimersByTime(2000)
  expect(placeOf("hub")).toEqual(before)
})

test("a long project name is shortened", () => {
  start(false)
  const [project] = graph("idle", 0)
  if (!project) throw new Error("No project")
  scene.setGraph([{ ...project, name: "A synthetic project with a very long name" }], NOW)
  vi.advanceTimersByTime(2000)
  expect(canvas.of(moving).names).toEqual(["A synthetic project wit…"])
})

test("the view stays where the user went when agents start or end", () => {
  start(false)
  scene.setGraph(graph("idle", 0), NOW)
  vi.advanceTimersByTime(2000)
  scene.chooseId("agent")
  vi.advanceTimersByTime(2000)
  scene.chooseId(null)
  const before = placeOf("hub")
  scene.setGraph(withNewAgent(), NOW)
  vi.advanceTimersByTime(2000)
  expect(placeOf("hub")).toEqual(before)
})

test("areas, colours by project and the theme change what is drawn", async () => {
  start(false)
  scene.setGraph(graph("waiting", 0), NOW)
  vi.advanceTimersByTime(2000)
  const drawn = () => {
    vi.advanceTimersByTime(100)
    return { still: [...canvas.of(still).colours], moving: [...canvas.of(moving).colours] }
  }
  const usual = drawn()
  scene.setLook({ areas: false, colourBy: "state", agentIds: ["codex"] })
  expect(drawn().still.length).toBeLessThan(usual.still.length)
  scene.setLook({ areas: true, colourBy: "project", agentIds: ["codex"] })
  expect(drawn().moving).not.toEqual(usual.moving)
  scene.setLook({ areas: true, colourBy: "state", agentIds: ["codex"] })
  expect(drawn()).toEqual(usual)
  document.head.replaceChildren()
  const theme = document.createElement("style")
  theme.textContent =
    ":root { --background: #111111; --foreground: #eeeeee; --muted-foreground: #999999; --accent-brand: #0d9488 }"
  document.head.append(theme)
  document.documentElement.className = "dark"
  // The change is noticed after the current code has run.
  await Promise.resolve()
  expect(drawn().still).not.toEqual(usual.still)
  document.documentElement.className = ""
})

test("1,000 nodes are laid out quickly", () => {
  vi.useRealTimers()
  start(false)
  const projects = Array.from({ length: 12 }, (_, p): GraphProject => {
    const [first] = graph("idle", 80)
    if (!first) throw new Error("No project")
    const id = (name: string) => `${p}:${name}`
    const agents = [1, 2, 3, 4].map((i) => node(id(`a${i}`), "live", id("hub"), "working"))
    const nodes = [node(id("hub"), "project", null, "idle"), ...agents]
    const past = first.past.map((row) => ({ ...row, id: id(row.id) }))
    return { id: String(p), name: `Project ${p}`, nodes, past }
  })
  const before = performance.now()
  scene.setGraph(projects, NOW)
  // It takes about 20 ms on an M6 Mac; the limit leaves room for slow test machines.
  expect(performance.now() - before).toBeLessThan(1000)
})
