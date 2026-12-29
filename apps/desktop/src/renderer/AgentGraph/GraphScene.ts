import type { Simulation } from "d3-force"
import {
  areaColour,
  blend,
  GRAPH_TOKENS,
  type GraphColours,
  type GraphToken,
  graphColours,
} from "./graphColours"
import {
  type LayoutNode,
  layoutProject,
  outlineProject,
  type Point,
  packProjects,
  placePast,
  projectSimulation,
  RADIUS,
} from "./graphLayout"
import { type ColourBy, type GraphNode, type GraphProject, graphShape } from "./graphModel"

interface SceneNode {
  data: GraphNode
  project: SceneProject
  parent: SceneNode | null
  links: SceneNode[]
  /** Place relative to the project once settled. */
  at: Point
  x: number
  y: number
  /** Where the current move started. */
  from: { x: number; y: number; alpha: number }
  alpha: number
  shown: boolean
  /** The drift added to the place, its size, and what makes each agent's drift different. */
  dx: number
  dy: number
  drift: number
  phase: number
}

interface ScenePast {
  id: string
  at: Point
  /** 0 for the last week, 1 for the last month, 2 for older. */
  age: 0 | 1 | 2
  alpha: number
  from: number
}

interface SceneProject {
  id: string
  name: string
  /** Position in the fixed list of colours, kept while the graph is open. */
  hue: number
  x: number
  y: number
  radius: number
  shape: string
  layout: LayoutNode[]
  area: Path2D
  hub: SceneNode
  nodes: Map<string, SceneNode>
  past: Map<string, ScenePast>
}

type Focus = { project: SceneProject; node: SceneNode } | { project: SceneProject; past: ScenePast }

interface Ease {
  key: string
  started: number
  duration: number
  step: (share: number) => void
  done: () => void
}

export interface SceneCallbacks {
  onHover: (id: string | null) => void
  onChoose: (id: string | null) => void
  onOpen: (id: string) => void
}

export interface SceneLook {
  areas: boolean
  colourBy: ColourBy
  /** Agent ids in a fixed order, so each keeps its colour. */
  agentIds: string[]
}

const DAY = 24 * 60 * 60 * 1000
/** Pause between two frames of the moving layer; with the frame itself, about 30 a second. */
const FRAME_PAUSE_MS = 25
const DOUBLE_CLICK_MS = 450
const TURN = 2 * Math.PI
/** How far agents drift, in graph units. */
const DRIFT = { working: 9, workingSubagent: 6, resting: 2 }

/** Smooth, never quite repeating movement between -1 and 1. */
function sway(seconds: number, phase: number): number {
  return (
    Math.sin(seconds * 0.83 + phase) * 0.55 +
    Math.sin(seconds * 1.37 + phase * 2.3) * 0.3 +
    Math.sin(seconds * 2.21 + phase * 4.1) * 0.15
  )
}

/** The same start of the drift for an agent every time the graph opens. */
function phaseOf(id: string): number {
  let hash = 7
  for (const letter of id) hash = (hash * 31 + letter.charCodeAt(0)) % 100_003
  return (hash % 1000) / 10
}

function smoothPath(loops: Point[][]): Path2D {
  const path = new Path2D()
  for (const loop of loops) {
    const middle = (i: number): Point => {
      const [ax, ay] = loop[i % loop.length] ?? [0, 0]
      const [bx, by] = loop[(i + 1) % loop.length] ?? [0, 0]
      return [(ax + bx) / 2, (ay + by) / 2]
    }
    path.moveTo(...middle(loop.length - 1))
    loop.forEach((point, i) => {
      path.quadraticCurveTo(...point, ...middle(i))
    })
    path.closePath()
  }
  return path
}

/**
 * Draws the agent graph on two canvases. The still one holds areas and past
 * sessions and is redrawn only after a change. The moving one holds the live
 * agents and is redrawn about 30 times a second, only while an agent works and
 * the window is visible. Without a moving canvas (the small preview) nothing
 * moves by itself. `destroy` stops every timer and listener.
 */
export class GraphScene {
  private projects = new Map<string, SceneProject>()
  private shape = ""
  private look: SceneLook = { areas: true, colourBy: "state", agentIds: [] }
  private colours: GraphColours
  private font = "sans-serif"
  private hues = new Map<string, number>()

  private width = 0
  private height = 0
  private density = 1
  private camera = { x: 0, y: 0, zoom: 1 }
  /** The user moved the view, so new agents must not move it again. */
  private moved = false

  private hovered: Focus | null = null
  private chosen: Focus | null = null
  private lit: Set<SceneNode | ScenePast> | null = null
  private dim = 0
  private card: HTMLElement | null = null
  private tip: HTMLElement | null = null

  private eases: Ease[] = []
  private frame: number | null = null
  private timer: number | null = null
  private cardTimer: number | undefined
  private loopFrame: number | null = null
  private clock = 0

  private press: {
    x: number
    y: number
    focus: Focus | null
    moved: boolean
    camera: { x: number; y: number }
  } | null = null
  private lastClick: { time: number; x: number; y: number; id: string } | null = null
  private dragged: SceneNode | null = null
  private drag: {
    project: SceneProject
    simulation: Simulation<LayoutNode, undefined>
  } | null = null

  private readonly stillContext: CanvasRenderingContext2D
  private readonly movingContext: CanvasRenderingContext2D | null
  private readonly motion: MediaQueryList | undefined
  private readonly cleanup: (() => void)[] = []

  constructor(
    private readonly host: HTMLElement,
    private readonly still: HTMLCanvasElement,
    private readonly moving: HTMLCanvasElement | null,
    private readonly callbacks: SceneCallbacks,
  ) {
    this.stillContext = context2d(still)
    this.movingContext = moving && context2d(moving)
    this.motion = window.matchMedia?.("(prefers-reduced-motion: reduce)")
    this.colours = this.readColours()

    const sizes = new ResizeObserver(() => this.resize())
    sizes.observe(host)
    // The theme provider writes the chosen theme and accent on the root element.
    const theme = new MutationObserver(() => {
      this.colours = this.readColours()
      this.paint()
    })
    theme.observe(document.documentElement, { attributeFilter: ["class", "style"] })
    this.cleanup.push(
      () => sizes.disconnect(),
      () => theme.disconnect(),
    )
    this.listen(document, "visibilitychange", () => {
      if (document.hidden) this.pause()
      else this.paint()
    })
    if (this.motion) this.listen(this.motion, "change", () => this.paint())
    if (moving) this.listenToPointer(moving)
    this.resize()
  }

  destroy(): void {
    this.pause()
    window.clearTimeout(this.cardTimer)
    this.eases = []
    this.drag = null
    for (const stop of this.cleanup.splice(0)) stop()
  }

  setLook(look: SceneLook): void {
    this.look = look
    this.paint()
  }

  /** The elements that follow the chosen and the hovered node. */
  setFollowers(card: HTMLElement | null, tip: HTMLElement | null): void {
    this.card = card
    this.tip = tip
    window.clearTimeout(this.cardTimer)
    if (card) {
      // The card can move under the pointer, so it lets the second click of a double click through.
      const wait = this.lastClick ? DOUBLE_CLICK_MS - (performance.now() - this.lastClick.time) : 0
      card.style.pointerEvents = wait > 0 ? "none" : ""
      if (wait > 0)
        this.cardTimer = window.setTimeout(() => {
          card.style.pointerEvents = ""
        }, wait)
    }
    this.follow()
  }

  setGraph(graph: GraphProject[], now: number): void {
    const shape = graphShape(graph)
    if (shape === this.shape) {
      for (const project of graph)
        for (const data of project.nodes) {
          const node = this.projects.get(project.id)?.nodes.get(data.id)
          if (node) node.data = data
        }
      this.paint()
      return
    }
    const first = this.shape === ""
    this.shape = shape
    const refit = !this.moved && !this.chosen
    // The new layout replaces the places a drag works on, so the drag ends here.
    if (this.dragged) {
      this.drop()
      this.press = null
    }
    this.drag = null
    this.updateProjects(graph, now)
    // The nodes may be new objects, or gone.
    if (this.hovered) {
      const hovered = this.find(idOf(this.hovered))
      if (hovered) this.hovered = hovered
      else this.hover(null)
    }
    if (this.chosen) {
      const chosen = this.find(idOf(this.chosen))
      if (chosen) this.chosen = chosen
      else this.choose(null)
    }
    this.updateLit()
    this.moveNodes(first ? 1100 : 750)
    if (!refit) return
    if (first) {
      const view = this.fitted()
      this.camera = { ...view, zoom: view.zoom * 0.86 }
    }
    this.fit(first ? 1100 : 750)
  }

  /** Highlight a node from outside the canvas, for example the one with keyboard focus. */
  hoverId(id: string | null): void {
    this.hover(id === null ? null : this.find(id))
  }

  chooseId(id: string | null): void {
    this.choose(id === null ? null : this.find(id))
  }

  /** Show everything again. */
  fit(duration: number): void {
    this.moved = false
    this.fly(this.fitted(), duration)
  }

  // --- Graph and layout ---------------------------------------------------------

  private updateProjects(graph: GraphProject[], now: number): void {
    const wanted = new Set(graph.map((project) => project.id))
    for (const project of this.projects.values())
      if (!wanted.has(project.id)) {
        for (const node of project.nodes.values()) node.shown = false
        project.past.clear()
        project.shape = ""
      }
    for (const source of graph) this.updateProject(source, now)
    const packed = packProjects(
      graph.flatMap(({ id }) => {
        const project = this.projects.get(id)
        return project ? [{ id, radius: project.radius }] : []
      }),
      new Map(
        [...this.projects.values()]
          .filter((project) => project.hub.alpha > 0)
          .map((project) => [project.id, [project.x, project.y] as const]),
      ),
    )
    for (const [id, [x, y]] of packed) {
      const project = this.projects.get(id)
      if (!project) continue
      project.x = x
      project.y = y
      if (project.hub.alpha > 0) continue
      // A new project grows out of its own centre.
      for (const node of project.nodes.values())
        if (node.alpha === 0) {
          node.x = x
          node.y = y
        }
    }
  }

  private updateProject(source: GraphProject, now: number): void {
    const root = source.nodes[0]
    if (!root) return
    let project = this.projects.get(source.id)
    if (!project) {
      const hue = this.hues.get(source.id) ?? this.hues.size
      this.hues.set(source.id, hue)
      project = {
        id: source.id,
        name: shortName(source.name),
        hue,
        x: 0,
        y: 0,
        radius: 0,
        shape: "",
        layout: [],
        area: new Path2D(),
        nodes: new Map(),
        past: new Map(),
      } as Omit<SceneProject, "hub"> as SceneProject
      project.hub = createNode(root, project, null)
      this.projects.set(source.id, project)
    }
    const shape = graphShape([source])
    const known = new Map([...project.nodes].map(([id, node]) => [id, node.at]))
    const kept = new Set(source.nodes.map((node) => node.id))
    for (const [id, node] of project.nodes) if (!kept.has(id)) node.shown = false
    for (const data of source.nodes) {
      const parent = data.parentId === null ? null : (project.nodes.get(data.parentId) ?? null)
      const node = project.nodes.get(data.id) ?? createNode(data, project, parent)
      node.data = data
      node.parent = parent
      node.shown = true
      node.links = []
      if (data === root) project.hub = node
      project.nodes.set(data.id, node)
    }
    for (const data of source.nodes)
      for (const id of [data.parentId, ...data.linkIds]) {
        const node = project.nodes.get(data.id)
        const other = id === null ? undefined : project.nodes.get(id)
        if (!node || !other) continue
        node.links.push(other)
        other.links.push(node)
      }
    project.name = shortName(source.name)
    if (shape === project.shape) return

    project.shape = shape
    project.layout = layoutProject(project.name, source.nodes, known)
    for (const place of project.layout) {
      const node = project.nodes.get(place.id)
      if (node) node.at = [place.x, place.y]
    }
    const places = placePast(source.past.length, project.name, project.layout)
    const before = project.past
    project.past = new Map(
      source.past.map((past, i) => {
        const days = (now - past.lastActivity) / DAY
        const alpha = before.get(past.id)?.alpha ?? 0
        const age = days <= 7 ? 0 : days <= 30 ? 1 : 2
        return [past.id, { id: past.id, at: places[i] ?? [0, 0], age, alpha, from: alpha }]
      }),
    )
    this.traceArea(project)
  }

  private traceArea(project: SceneProject): void {
    const outline = outlineProject(
      project.layout,
      [...project.past.values()].map((past) => past.at),
    )
    project.area = smoothPath(outline.loops)
    project.radius = outline.radius
  }

  private moveNodes(duration: number): void {
    for (const node of this.allNodes()) {
      if (node.alpha === 0 && node.parent && node.parent.alpha > 0) {
        node.x = node.parent.x
        node.y = node.parent.y
      }
      node.from = { x: node.x, y: node.y, alpha: node.alpha }
    }
    for (const project of this.projects.values())
      for (const past of project.past.values()) past.from = past.alpha
    this.ease(
      "move",
      duration,
      (share) => {
        for (const node of this.allNodes()) {
          const { from, at, project } = node
          node.alpha = from.alpha + ((node.shown ? 1 : 0) - from.alpha) * share
          if (!node.shown) continue
          node.x = from.x + (project.x + at[0] - from.x) * share
          node.y = from.y + (project.y + at[1] - from.y) * share
        }
        for (const project of this.projects.values())
          for (const past of project.past.values()) past.alpha = past.from + (1 - past.from) * share
      },
      () => {
        for (const project of this.projects.values()) {
          for (const [id, node] of project.nodes) if (!node.shown) project.nodes.delete(id)
          if (project.nodes.size === 0) this.projects.delete(project.id)
        }
      },
    )
  }

  private *allNodes(): Generator<SceneNode> {
    for (const project of this.projects.values()) yield* project.nodes.values()
  }

  private find(id: string): Focus | null {
    for (const project of this.projects.values()) {
      const node = project.nodes.get(id)
      if (node?.shown) return { project, node }
      const past = project.past.get(id)
      if (past) return { project, past }
    }
    return null
  }

  // --- View -----------------------------------------------------------------------

  private fitted(): { x: number; y: number; zoom: number } {
    const shown = [...this.projects.values()].filter((project) => project.hub.shown)
    if (shown.length === 0) return { x: 0, y: 0, zoom: 1 }
    const left = Math.min(...shown.map((project) => project.x - project.radius))
    const right = Math.max(...shown.map((project) => project.x + project.radius))
    const top = Math.min(...shown.map((project) => project.y - project.radius))
    const bottom = Math.max(...shown.map((project) => project.y + project.radius))
    const margin = this.moving ? 40 : 4
    const zoom = Math.min(
      Math.max(1, this.width - margin) / (right - left),
      Math.max(1, this.height - margin) / (bottom - top),
      1.9,
    )
    return { x: (left + right) / 2, y: (top + bottom) / 2, zoom }
  }

  private fly(to: { x: number; y: number; zoom: number }, duration: number): void {
    const from = { ...this.camera }
    this.ease(
      "camera",
      duration,
      (share) => {
        this.camera = {
          x: from.x + (to.x - from.x) * share,
          y: from.y + (to.y - from.y) * share,
          zoom: from.zoom * (to.zoom / from.zoom) ** share,
        }
      },
      () => {},
    )
  }

  private resize(): void {
    const { width, height } = this.host.getBoundingClientRect()
    this.width = width
    this.height = height
    this.density = Math.min(2, window.devicePixelRatio || 1)
    for (const canvas of [this.still, this.moving]) {
      if (!canvas) continue
      canvas.width = Math.round(width * this.density)
      canvas.height = Math.round(height * this.density)
    }
    if (!this.moved && !this.chosen) this.camera = this.fitted()
    this.eases = this.eases.filter((ease) => ease.key !== "camera")
    // Setting the size clears a canvas, so draw again before the browser shows it.
    this.drawNow()
  }

  private readColours(): GraphColours {
    const style = getComputedStyle(document.documentElement)
    this.font = getComputedStyle(this.host).fontFamily || "sans-serif"
    const tokens = new Map<GraphToken, string>(
      GRAPH_TOKENS.map((name) => [name, style.getPropertyValue(`--${name}`)]),
    )
    return graphColours((name) => tokens.get(name) ?? "")
  }

  // --- Focus ------------------------------------------------------------------------

  private hover(focus: Focus | null): void {
    if ((focus && idOf(focus)) === (this.hovered && idOf(this.hovered))) return
    const before = this.hovered ?? this.chosen
    this.hovered = focus
    if (this.moving) this.moving.style.cursor = focus ? "pointer" : "grab"
    this.callbacks.onHover(focus && idOf(focus))
    this.updateLit()
    if (this.lit && !before) {
      this.dim = 0
      this.ease(
        "dim",
        160,
        (share) => {
          this.dim = share
        },
        () => {},
      )
    } else this.paint()
  }

  private choose(focus: Focus | null): void {
    if (focus === null && this.chosen === null) return
    this.chosen = focus
    this.callbacks.onChoose(focus && idOf(focus))
    this.updateLit()
    if (!focus) {
      this.paint()
      return
    }
    this.dim = 1
    this.moved = true
    if ("node" in focus && focus.node === focus.project.hub) {
      const size = focus.project.radius * 2 + 60
      const zoom = Math.min(this.width / size, (this.height - 80) / size, 2.2)
      this.fly({ x: focus.project.x, y: focus.project.y, zoom: Math.max(0.1, zoom) }, 650)
      return
    }
    const place = this.placeOf(focus)
    this.fly({ ...place, zoom: Math.max(this.camera.zoom, 1.75) }, 650)
  }

  /** The focused node, what it hangs from and what hangs from it. */
  private updateLit(): void {
    const focus = this.hovered ?? this.chosen
    if (!focus) {
      this.lit = null
      return
    }
    const lit = new Set<SceneNode | ScenePast>([focus.project.hub])
    this.lit = lit
    if ("past" in focus) {
      lit.add(focus.past)
      return
    }
    const { node, project } = focus
    if (node === project.hub) {
      for (const other of project.nodes.values()) lit.add(other)
      for (const past of project.past.values()) lit.add(past)
      return
    }
    for (let up: SceneNode | null = node; up; up = up.parent) lit.add(up)
    const addChildren = (from: SceneNode) => {
      for (const other of from.links)
        if (!lit.has(other) && (other.parent === from || from === node)) {
          lit.add(other)
          addChildren(other)
        }
    }
    addChildren(node)
  }

  private placeOf(focus: Focus): { x: number; y: number } {
    if ("node" in focus) return { x: focus.node.x + focus.node.dx, y: focus.node.y + focus.node.dy }
    const { hub } = focus.project
    return { x: hub.x + focus.past.at[0], y: hub.y + focus.past.at[1] }
  }

  /** Move the card and the tooltip with their nodes, inside the view. */
  private follow(): void {
    for (const [element, focus] of [
      [this.card, this.chosen],
      [this.tip, this.hovered],
    ] as const) {
      if (!element || !focus) continue
      const place = this.placeOf(focus)
      const x = (place.x - this.camera.x) * this.camera.zoom + this.width / 2
      const y = (place.y - this.camera.y) * this.camera.zoom + this.height / 2
      const gap = 22 * this.scale()
      // On the right edge the box moves to the other side of the node.
      const left =
        x + gap + element.offsetWidth > this.width - 8 ? x - gap - element.offsetWidth : x + gap
      const top = Math.max(
        8,
        Math.min(this.height - element.offsetHeight - 8, y - element.offsetHeight / 2),
      )
      element.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`
    }
  }

  // --- Time ----------------------------------------------------------------------

  private ease(
    key: string,
    duration: number,
    step: (share: number) => void,
    done: () => void,
  ): void {
    this.eases = this.eases.filter((ease) => ease.key !== key)
    if (this.motion?.matches || !this.moving) {
      step(1)
      done()
    } else this.eases.push({ key, started: performance.now(), duration, step, done })
    this.paint()
  }

  /** Draw both layers in the next frame, and keep going while something still moves. */
  private paint(): void {
    if (this.frame !== null || document.hidden) return
    this.frame = window.requestAnimationFrame(() => {
      this.frame = null
      const now = performance.now()
      for (const ease of [...this.eases]) {
        const share = Math.min(1, Math.max(0, (now - ease.started) / ease.duration))
        ease.step(1 - (1 - share) ** 3)
        if (share < 1) continue
        this.eases = this.eases.filter((other) => other !== ease)
        ease.done()
      }
      if (this.drag) this.stepDrag()
      this.drawNow()
      if (this.eases.length > 0 || this.drag) this.paint()
    })
  }

  private drawNow(): void {
    if (this.width === 0 || this.height === 0) return
    this.drawStill()
    if (this.movingContext) this.moveAndDraw(performance.now())
    else this.drawLive(this.stillContext)
    this.follow()
    this.keepMoving()
  }

  private isBusy(): boolean {
    for (const node of this.allNodes())
      if (node.shown && node.data.state === "working" && isAgent(node)) return true
    return false
  }

  /** Redraw the moving layer after a pause, unless it already waits for its turn. */
  private keepMoving(): void {
    if (this.timer !== null || this.loopFrame !== null) return
    if (!this.moving || document.hidden || this.motion?.matches) return
    if (!this.isBusy() && !this.isDrifting()) return
    this.timer = window.setTimeout(() => {
      this.timer = null
      this.loopFrame = window.requestAnimationFrame((now) => {
        this.loopFrame = null
        this.moveAndDraw(now)
        this.follow()
        this.keepMoving()
      })
    }, FRAME_PAUSE_MS)
  }

  private isDrifting(): boolean {
    for (const node of this.allNodes()) if (node.drift > 0.05) return true
    return false
  }

  private pause(): void {
    if (this.frame !== null) window.cancelAnimationFrame(this.frame)
    if (this.loopFrame !== null) window.cancelAnimationFrame(this.loopFrame)
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.frame = this.loopFrame = this.timer = null
  }

  private moveAndDraw(now: number): void {
    if (!this.movingContext) return
    this.clock = now / 1000
    const busy = this.isBusy() && !this.motion?.matches
    const held = [this.hovered, this.chosen].map((focus) =>
      focus && "node" in focus ? focus.node : null,
    )
    for (const node of this.allNodes()) {
      if (node.data.kind === "project") continue
      const working = isAgent(node) && node.data.state === "working"
      // A node under the pointer holds still, so it is easy to click.
      const goal =
        !busy || node === this.dragged || held.includes(node)
          ? 0
          : !working
            ? DRIFT.resting
            : node.data.kind === "live"
              ? DRIFT.working
              : DRIFT.workingSubagent
      node.drift += (goal - node.drift) * 0.07
      if (goal === 0 && node.drift < 0.05) node.drift = 0
      const pull = node.parent && node.parent.data.kind !== "project" ? 0.6 : 0
      node.dx = sway(this.clock, node.phase) * node.drift + pull * (node.parent?.dx ?? 0)
      node.dy = sway(this.clock, node.phase + 40) * node.drift + pull * (node.parent?.dy ?? 0)
    }
    this.movingContext.setTransform(this.density, 0, 0, this.density, 0, 0)
    this.movingContext.clearRect(0, 0, this.width, this.height)
    this.drawLive(this.movingContext)
  }

  // --- Drawing ---------------------------------------------------------------------

  private scale(): number {
    return Math.max(this.moving ? 0.55 : 0.3, Math.min(2.4, this.camera.zoom))
  }
  private screenX(x: number): number {
    return (x - this.camera.x) * this.camera.zoom + this.width / 2
  }
  private screenY(y: number): number {
    return (y - this.camera.y) * this.camera.zoom + this.height / 2
  }

  private hueOf(project: SceneProject): string | undefined {
    return this.colours.hues[project.hue]
  }
  private areaOf(project: SceneProject): string {
    if (!this.look.areas) return this.colours.background
    return areaColour(this.colours, this.look.colourBy, this.hueOf(project))
  }
  private colourOf(node: SceneNode): string {
    const { colourBy, agentIds } = this.look
    if (colourBy === "project") return this.hueOf(node.project) ?? this.colours.soft
    if (colourBy === "agent")
      return this.colours.hues[agentIds.indexOf(node.data.agentId)] ?? this.colours.soft
    return this.colours.working
  }
  /** Nodes outside the focus step back. */
  private visibility(item: SceneNode | ScenePast): number {
    return this.lit && !this.lit.has(item) ? 1 - 0.7 * this.dim : 1
  }

  private drawStill(): void {
    const c = this.stillContext
    c.setTransform(this.density, 0, 0, this.density, 0, 0)
    c.fillStyle = this.colours.background
    c.fillRect(0, 0, this.width, this.height)
    if (this.look.areas)
      for (const project of this.projects.values()) {
        c.save()
        c.globalAlpha = project.hub.alpha
        c.translate(this.screenX(project.hub.x), this.screenY(project.hub.y))
        c.scale(this.camera.zoom, this.camera.zoom)
        c.fillStyle = this.areaOf(project)
        c.fill(project.area)
        c.restore()
      }
    // One fill per age and focus, however many sessions there are.
    const r = 2.7 * this.scale()
    for (const age of [0, 1, 2] as const)
      for (const near of this.lit ? [true, false] : [true]) {
        let alpha = 0
        c.beginPath()
        for (const { hub, past } of this.projects.values())
          for (const dot of past.values()) {
            if (dot.age !== age || (this.lit && this.lit.has(dot) !== near)) continue
            const x = this.screenX(hub.x + dot.at[0])
            const y = this.screenY(hub.y + dot.at[1])
            if (x < -r || y < -r || x > this.width + r || y > this.height + r) continue
            c.moveTo(x + r, y)
            c.arc(x, y, r, 0, TURN)
            alpha = Math.max(alpha, dot.alpha)
          }
        c.globalAlpha = alpha * (near ? 1 : 1 - 0.6 * this.dim)
        c.fillStyle = this.colours.past[age]
        c.fill()
      }
    c.globalAlpha = 1
  }

  private drawLive(c: CanvasRenderingContext2D): void {
    this.drawFocusedPast(c)
    for (const node of this.allNodes()) this.drawLinks(c, node)
    c.setLineDash([])
    for (const node of this.allNodes()) this.drawNode(c, node)
    if (this.moving) this.drawNames(c)
    c.globalAlpha = 1
  }

  private drawFocusedPast(c: CanvasRenderingContext2D): void {
    const focus = this.hovered ?? this.chosen
    if (!focus || !("past" in focus)) return
    const { x, y } = this.placeOf(focus)
    const { hub } = focus.project
    c.globalAlpha = this.dim
    c.strokeStyle = c.fillStyle = this.colours.soft
    c.lineWidth = 1
    c.beginPath()
    c.moveTo(this.screenX(x), this.screenY(y))
    c.lineTo(this.screenX(hub.x), this.screenY(hub.y))
    c.stroke()
    c.beginPath()
    c.arc(this.screenX(x), this.screenY(y), 4 * this.scale(), 0, TURN)
    c.fill()
  }

  private drawLinks(c: CanvasRenderingContext2D, node: SceneNode): void {
    const work = isWork(node)
    for (const other of node.links) {
      // Each link is drawn once, from the node that hangs to the one it hangs from.
      if (other.parent === node || (!work && isWork(other))) continue
      const alpha = Math.min(node.alpha, other.alpha)
      if (alpha < 0.01) continue
      const lit = this.lit?.has(node) && this.lit.has(other)
      c.globalAlpha = alpha * Math.min(this.visibility(node), this.visibility(other))
      c.strokeStyle = lit
        ? blend(this.colours.line, this.colourOf(work ? other : node), 0.75 * this.dim)
        : this.colours.line
      c.lineWidth = (lit ? 1.4 : 1) * Math.min(1.4, this.scale())
      c.setLineDash(work ? [3, 3] : [])
      c.beginPath()
      c.moveTo(this.screenX(other.x + other.dx), this.screenY(other.y + other.dy))
      c.lineTo(this.screenX(node.x + node.dx), this.screenY(node.y + node.dy))
      c.stroke()
    }
  }

  private drawNode(c: CanvasRenderingContext2D, node: SceneNode): void {
    if (node.alpha < 0.01) return
    const { colours, look } = this
    const { kind, state } = node.data
    const z = this.scale()
    const chosen = this.chosen && "node" in this.chosen && this.chosen.node === node
    const x = this.screenX(node.x + node.dx)
    const y = this.screenY(node.y + node.dy)
    const r = RADIUS[kind] * z * (0.6 + 0.4 * node.alpha) * (chosen ? 1.18 : 1)
    if (x < -60 || y < -60 || x > this.width + 60 || y > this.height + 60) return
    const waiting = state === "waiting" && isAgent(node)
    const size = kind === "project" ? r * 0.62 : r
    c.globalAlpha = node.alpha * this.visibility(node)
    // A gap in the area's colour keeps the links off the node.
    c.fillStyle = this.areaOf(node.project)
    c.beginPath()
    c.arc(x, y, size + (waiting ? 7 : 3) * z, 0, TURN)
    c.fill()
    const colour = this.colourOf(node)
    if (isWork(node)) {
      c.save()
      c.translate(x, y)
      if (kind === "branch") c.rotate(Math.PI / 4)
      c.beginPath()
      c.roundRect(-r * 0.8, -r * 0.8, r * 1.6, r * 1.6, 1.5 * z)
      c.fillStyle = colours.background
      c.fill()
      c.strokeStyle = colours.soft
      c.lineWidth = 1.2 * z
      c.stroke()
      c.restore()
      return
    }
    const byState = look.colourBy === "state"
    if (kind === "project") c.fillStyle = look.colourBy === "project" ? colour : colours.ink
    else if (state === "idle")
      c.fillStyle = byState ? colours.idle : blend(colours.background, colour, 0.38)
    else c.fillStyle = waiting && byState ? colours.waiting : colour
    c.beginPath()
    c.arc(x, y, size, 0, TURN)
    c.fill()
    if (waiting) {
      c.strokeStyle = colours.waiting
      c.lineWidth = 1.5 * z
      c.beginPath()
      c.arc(x, y, r + 4 * z, 0, TURN)
      c.stroke()
    } else if (state === "working" && isAgent(node)) {
      // The ring breathes: it grows and shrinks inside a working agent.
      const wave = 0.5 + 0.5 * Math.sin(this.clock * 2.4 + node.phase)
      c.globalAlpha *= 0.9 - 0.35 * wave
      c.strokeStyle = colours.background
      c.lineWidth = Math.max(0.9, 0.11 * r)
      c.beginPath()
      c.arc(x, y, r * (0.24 + 0.4 * wave), 0, TURN)
      c.stroke()
    }
  }

  /** Only projects have a written name; the rest shows on hover and click. */
  private drawNames(c: CanvasRenderingContext2D): void {
    const z = this.scale()
    const size = Math.max(11.5, Math.min(14, 12 * z))
    c.font = `500 ${size}px ${this.font}`
    c.textAlign = "center"
    c.textBaseline = "middle"
    c.lineJoin = "round"
    c.lineWidth = 3.5
    const used: { left: number; right: number; y: number }[] = []
    const inFocus = (project: SceneProject) => Number(this.lit?.has(project.hub) ?? false)
    for (const project of [...this.projects.values()].sort((a, b) => inFocus(b) - inFocus(a))) {
      const { hub, name } = project
      const x = this.screenX(hub.x)
      const y = this.screenY(hub.y) + 6 * z + size * 0.95
      if (x < -120 || y < -20 || x > this.width + 120 || y > this.height + 20) continue
      const half = c.measureText(name).width / 2 + 3
      // Far zoomed out, a name that would cover another one is left out.
      if (used.some((o) => x - half < o.right && x + half > o.left && Math.abs(y - o.y) < size))
        continue
      used.push({ left: x - half, right: x + half, y })
      c.globalAlpha = hub.alpha * this.visibility(hub)
      c.strokeStyle = this.areaOf(project)
      c.strokeText(name, x, y)
      c.fillStyle = this.colours.ink
      c.fillText(name, x, y)
    }
  }

  // --- Pointer -----------------------------------------------------------------------

  private listen(
    target: EventTarget,
    type: string,
    listener: (event: never) => void,
    options?: AddEventListenerOptions,
  ): void {
    target.addEventListener(type, listener as EventListener, options)
    this.cleanup.push(() => target.removeEventListener(type, listener as EventListener, options))
  }

  private listenToPointer(canvas: HTMLCanvasElement): void {
    const at = (event: MouseEvent) => {
      const box = canvas.getBoundingClientRect()
      return { x: event.clientX - box.left, y: event.clientY - box.top }
    }
    this.listen(canvas, "pointerdown", (event: PointerEvent) => {
      if (event.button !== 0) return
      const { x, y } = at(event)
      canvas.setPointerCapture(event.pointerId)
      this.press = { x, y, focus: this.hit(x, y), moved: false, camera: { ...this.camera } }
    })
    this.listen(canvas, "pointermove", (event: PointerEvent) => {
      const { x, y } = at(event)
      if (!this.press) this.hover(this.hit(x, y))
      else this.movePress(this.press, x, y)
    })
    this.listen(canvas, "pointerup", (event: PointerEvent) => {
      const { press } = this
      this.press = null
      if (this.dragged) this.drop()
      if (press && !press.moved) this.click(press.focus, at(event))
      else canvas.style.cursor = "grab"
    })
    this.listen(canvas, "pointercancel", () => {
      this.press = null
      if (this.dragged) this.drop()
    })
    this.listen(canvas, "pointerleave", () => {
      if (!this.press) this.hover(null)
    })
    this.listen(
      canvas,
      "wheel",
      (event: WheelEvent) => {
        event.preventDefault()
        const { x, y } = at(event)
        const point = this.toGraph(x, y)
        const speed = event.ctrlKey ? 0.012 : 0.0022
        const zoom = Math.max(0.1, Math.min(5, this.camera.zoom * Math.exp(-event.deltaY * speed)))
        this.setCamera({
          x: point.x - (x - this.width / 2) / zoom,
          y: point.y - (y - this.height / 2) / zoom,
          zoom,
        })
      },
      { passive: false },
    )
  }

  private setCamera(camera: { x: number; y: number; zoom: number }): void {
    this.moved = true
    this.eases = this.eases.filter((ease) => ease.key !== "camera")
    this.camera = camera
    this.paint()
  }

  private toGraph(x: number, y: number): { x: number; y: number } {
    return {
      x: (x - this.width / 2) / this.camera.zoom + this.camera.x,
      y: (y - this.height / 2) / this.camera.zoom + this.camera.y,
    }
  }

  /** The nearest node within a few pixels. Live nodes win over past sessions. */
  private hit(x: number, y: number): Focus | null {
    const reach = 7
    let best: Focus | null = null
    let distance = reach
    for (const node of this.allNodes()) {
      if (!node.shown) continue
      const away =
        Math.hypot(this.screenX(node.x + node.dx) - x, this.screenY(node.y + node.dy) - y) -
        RADIUS[node.data.kind] * this.scale()
      if (away >= distance) continue
      distance = away
      best = { project: node.project, node }
    }
    if (best) return best
    for (const project of this.projects.values())
      for (const past of project.past.values()) {
        const away = Math.hypot(
          this.screenX(project.hub.x + past.at[0]) - x,
          this.screenY(project.hub.y + past.at[1]) - y,
        )
        if (away >= distance) continue
        distance = away
        best = { project, past }
      }
    return best
  }

  /**
   * The first click moves the view, so the second one may land beside the node.
   * It still opens the node of the first click.
   */
  private click(focus: Focus | null, { x, y }: { x: number; y: number }): void {
    const last = this.lastClick
    this.lastClick = null
    const now = performance.now()
    if (last && now - last.time < DOUBLE_CLICK_MS && Math.hypot(last.x - x, last.y - y) < 6) {
      this.callbacks.onOpen(last.id)
      return
    }
    if (focus) this.lastClick = { time: now, x, y, id: idOf(focus) }
    this.choose(focus)
  }

  private movePress(press: NonNullable<GraphScene["press"]>, x: number, y: number): void {
    if (!press.moved) {
      if (Math.hypot(x - press.x, y - press.y) < 4) return
      press.moved = true
      if (press.focus && "node" in press.focus) this.grab(press.focus.node)
    }
    const node = this.dragged
    if (!node) {
      this.setCamera({
        x: press.camera.x - (x - press.x) / this.camera.zoom,
        y: press.camera.y - (y - press.y) / this.camera.zoom,
        zoom: this.camera.zoom,
      })
      if (this.moving) this.moving.style.cursor = "grabbing"
      return
    }
    const point = this.toGraph(x, y)
    const { project } = node
    if (node === project.hub) {
      const [dx, dy] = [point.x - node.x, point.y - node.y]
      project.x += dx
      project.y += dy
      for (const other of project.nodes.values()) {
        other.x += dx
        other.y += dy
      }
    } else {
      const place = project.layout.find((other) => other.id === node.data.id)
      if (place) {
        place.fx = point.x - project.x
        place.fy = point.y - project.y
      }
    }
    this.paint()
  }

  // --- Dragging: only the touched project moves, then its simulation ends ------------

  private grab(node: SceneNode): void {
    this.dragged = node
    this.moved = true
    // Finish a running move first, so both do not place the same nodes.
    for (const ease of this.eases.filter((ease) => ease.key === "move")) {
      ease.step(1)
      ease.done()
    }
    this.eases = this.eases.filter((ease) => ease.key !== "move")
    const { project } = node
    if (node === project.hub) return
    const simulation = projectSimulation(project.name, project.layout)
    this.drag = { project, simulation: simulation.alpha(0.5).alphaTarget(0.25) }
  }

  private drop(): void {
    const node = this.dragged
    this.dragged = null
    const place = node?.project.layout.find((other) => other.id === node.data.id)
    if (place && node !== node?.project.hub) place.fx = place.fy = null
    this.drag?.simulation.alphaTarget(0)
    this.paint()
  }

  private stepDrag(): void {
    if (!this.drag) return
    const { project, simulation } = this.drag
    simulation.tick()
    for (const place of project.layout) {
      const node = project.nodes.get(place.id)
      if (!node) continue
      node.at = [place.x, place.y]
      node.x = project.x + place.x
      node.y = project.y + place.y
    }
    this.traceArea(project)
    if (!this.dragged && simulation.alpha() < 0.02) this.drag = null
  }
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext("2d")
  if (!context) throw new Error("The agent graph could not start its canvas")
  return context
}

function createNode(data: GraphNode, project: SceneProject, parent: SceneNode | null): SceneNode {
  const x = parent?.x ?? project.x
  const y = parent?.y ?? project.y
  return {
    data,
    project,
    parent,
    links: [],
    at: [0, 0],
    x,
    y,
    from: { x, y, alpha: 0 },
    alpha: 0,
    shown: true,
    dx: 0,
    dy: 0,
    drift: 0,
    phase: phaseOf(data.id),
  }
}

/** A long name would cover the project beside it. Hovering shows it in full. */
const shortName = (name: string) => (name.length > 24 ? `${name.slice(0, 23)}…` : name)
const idOf = (focus: Focus) => ("node" in focus ? focus.node.data.id : focus.past.id)
const isWork = ({ data }: SceneNode) => data.kind === "task" || data.kind === "branch"
const isAgent = ({ data }: SceneNode) => data.kind === "live" || data.kind === "subagent"
