import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationNodeDatum,
} from "d3-force"
import type { GraphNode } from "./graphModel"

export type Point = readonly [x: number, y: number]

/** A node while its project is laid out; the project itself stays at 0, 0. */
export interface LayoutNode extends SimulationNodeDatum {
  id: string
  kind: GraphNode["kind"]
  parentId: string | null
  linkIds: string[]
  r: number
  x: number
  y: number
}

/** Node sizes in graph units. */
export const RADIUS: Record<GraphNode["kind"], number> = {
  project: 7,
  live: 10,
  subagent: 5.5,
  task: 5,
  branch: 5,
}

/** Angle between neighbours in a sunflower, which fills a disc evenly. */
const GOLDEN_ANGLE = 2.399963
const LINK_LENGTH: Record<GraphNode["kind"], number> = {
  project: 56,
  live: 56,
  subagent: 27,
  task: 38,
  branch: 38,
}
/** Half the width a project's name takes, per character. */
const NAME_HALF_WIDTH = 3.7

/** One project's forces: links pull, nodes push, and the strip with the name stays free. */
export function projectSimulation(
  name: string,
  nodes: LayoutNode[],
): Simulation<LayoutNode, undefined> {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const links = nodes.flatMap((node) =>
    [node.parentId, ...node.linkIds].flatMap((id) => {
      const other = id === null ? undefined : byId.get(id)
      return other ? [{ source: other, target: node }] : []
    }),
  )
  const keepNameFree = () => {
    for (const node of nodes) {
      if (node.kind === "project") continue
      const half = name.length * NAME_HALF_WIDTH + node.r + 6
      if (Math.abs(node.x) >= half || node.y <= -4 || node.y >= 40) continue
      node.vx = (node.vx ?? 0) + (node.x < 0 ? -1.6 : 1.6)
      node.vy = (node.vy ?? 0) + (node.y > 16 ? 1.8 : -1)
    }
  }
  return forceSimulation(nodes)
    .stop()
    .force(
      "link",
      forceLink<LayoutNode, { source: LayoutNode; target: LayoutNode }>(links)
        .distance((link) => LINK_LENGTH[link.target.kind])
        .strength(0.6),
    )
    .force(
      "charge",
      forceManyBody<LayoutNode>()
        .strength((node) => (node.kind === "live" ? -230 : -60))
        .distanceMax(240),
    )
    .force(
      "collide",
      forceCollide<LayoutNode>((node) => (node.kind === "live" ? 25 : node.r + 6)),
    )
    .force("name", keepNameFree)
}

/**
 * Settle a project in one go. Nodes in `known` start from their earlier place, so
 * a new agent moves the others only a little. The same input gives the same result.
 */
export function layoutProject(
  name: string,
  graph: Pick<GraphNode, "id" | "kind" | "parentId" | "linkIds">[],
  known: ReadonlyMap<string, Point>,
): LayoutNode[] {
  const placed = new Map<string, LayoutNode>()
  const nodes = graph.map((node, index) => {
    const parent = node.parentId === null ? undefined : placed.get(node.parentId)
    const angle = index * GOLDEN_ANGLE
    const [x, y] = known.get(node.id) ?? [
      (parent?.x ?? 0) + Math.cos(angle) * 20,
      (parent?.y ?? 0) + Math.sin(angle) * 20,
    ]
    const { id, kind, parentId, linkIds } = node
    const row: LayoutNode = { id, kind, parentId, linkIds, r: RADIUS[kind], x, y }
    if (kind === "project") {
      row.x = row.y = 0
      row.fx = row.fy = 0
    }
    placed.set(id, row)
    return row
  })
  projectSimulation(name, nodes).tick(220)
  return nodes
}

/** Places for past sessions, nearest first, clear of the live nodes and the project's name. */
export function placePast(count: number, name: string, nodes: LayoutNode[]): Point[] {
  const places: Point[] = []
  for (let slot = 1; places.length < count; slot += 1) {
    const radius = 8.6 * Math.sqrt(slot + 6)
    const angle = slot * GOLDEN_ANGLE
    // A small fixed offset per slot keeps the dots from looking like a printed pattern.
    const x = Math.cos(angle) * radius + (((slot * 7919) % 13) - 6) * 0.22
    const y = Math.sin(angle) * radius + (((slot * 104729) % 13) - 6) * 0.22
    if (Math.abs(x) < name.length * NAME_HALF_WIDTH + 6 && y > 4 && y < 27) continue
    if (nodes.some((node) => Math.hypot(node.x - x, node.y - y) < node.r + 8)) continue
    places.push([x, y])
  }
  return places
}

/** How far an area reaches from a link, how softly two reaches join, and the tracing step. */
const REACH = 27
const JOIN = 13
const CELL = 9

export interface Outline {
  /** Closed loops around the project, relative to its centre. */
  loops: Point[][]
  /** Distance from the centre that contains the whole area. */
  radius: number
}

/**
 * One soft shape around a project's branches and past sessions. The distances to
 * every link are joined smoothly, and the zero line is traced with marching squares.
 */
export function outlineProject(nodes: LayoutNode[], past: Point[]): Outline {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const branches = nodes.flatMap((node) => {
    const parent = node.parentId === null ? undefined : byId.get(node.parentId)
    if (!parent) return []
    const reach = REACH + (node.kind === "live" ? 4 : -4)
    return [{ x: node.x, y: node.y, dx: parent.x - node.x, dy: parent.y - node.y, reach }]
  })
  const core = past.reduce((far, [x, y]) => Math.max(far, Math.hypot(x, y) + 10), 24)
  const field = (x: number, y: number) => {
    let sum = Math.exp((core - Math.hypot(x, y)) / JOIN)
    for (const branch of branches) {
      const length = branch.dx * branch.dx + branch.dy * branch.dy || 1
      const along = ((x - branch.x) * branch.dx + (y - branch.y) * branch.dy) / length
      const t = Math.max(0, Math.min(1, along))
      const distance = Math.hypot(x - branch.x - branch.dx * t, y - branch.y - branch.dy * t)
      sum += Math.exp((branch.reach - distance) / JOIN)
    }
    return Math.log(sum)
  }
  const radius =
    nodes.reduce((far, node) => Math.max(far, Math.hypot(node.x, node.y)), core) + REACH + 6

  const half = Math.ceil((radius + 40) / CELL)
  const width = 2 * half + 1
  const at = (index: number) => (index - half) * CELL
  const values = new Float32Array(width * width)
  for (let j = 0; j < width; j += 1)
    for (let i = 0; i < width; i += 1) values[j * width + i] = field(at(i), at(j))
  const value = (index: number) => values[index] ?? 0

  // Each crossed grid edge is one point: 2k for the edge right of k, 2k + 1 for the one below it.
  const next = new Map<number, number>()
  for (let j = 0; j < width - 1; j += 1) {
    for (let i = 0; i < width - 1; i += 1) {
      const k = j * width + i
      const top = 2 * k
      const left = 2 * k + 1
      const right = 2 * (k + 1) + 1
      const bottom = 2 * (k + width)
      const corners =
        (value(k) > 0 ? 1 : 0) |
        (value(k + 1) > 0 ? 2 : 0) |
        (value(k + width + 1) > 0 ? 4 : 0) |
        (value(k + width) > 0 ? 8 : 0)
      const crossings: Record<number, number[]> = {
        1: [left, top],
        2: [top, right],
        3: [left, right],
        4: [right, bottom],
        5: [left, top, right, bottom],
        6: [top, bottom],
        7: [left, bottom],
        8: [bottom, left],
        9: [bottom, top],
        10: [top, right, bottom, left],
        11: [bottom, right],
        12: [right, left],
        13: [right, top],
        14: [top, left],
      }
      const [a, b, c, d] = crossings[corners] ?? []
      if (a !== undefined && b !== undefined) next.set(a, b)
      if (c !== undefined && d !== undefined) next.set(c, d)
    }
  }
  const point = (edge: number): Point => {
    const k = edge >> 1
    const down = (edge & 1) === 1
    const start = value(k)
    const share = start / (start - value(down ? k + width : k + 1))
    const x = at(k % width)
    const y = at(Math.floor(k / width))
    return down ? [x, y + share * CELL] : [x + share * CELL, y]
  }
  const loops: Point[][] = []
  for (const start of [...next.keys()]) {
    const loop: Point[] = []
    let edge = start
    for (let to = next.get(edge); to !== undefined; to = next.get(edge)) {
      loop.push(point(edge))
      next.delete(edge)
      edge = to
    }
    if (loop.length > 3) loops.push(loop)
  }
  return { loops, radius }
}

/** Put the projects next to each other without overlap; `known` places keep the order stable. */
export function packProjects(
  projects: { id: string; radius: number }[],
  known: ReadonlyMap<string, Point>,
): Map<string, Point> {
  const discs = projects.map(({ id, radius }, index) => {
    const spread = Math.sqrt(index)
    const [x, y] = known.get(id) ?? [
      Math.cos(index * GOLDEN_ANGLE) * 160 * spread,
      Math.sin(index * GOLDEN_ANGLE) * 100 * spread,
    ]
    return { id, radius, x, y }
  })
  forceSimulation(discs)
    .stop()
    .force("x", forceX(0).strength(0.09))
    .force("y", forceY(0).strength(0.16))
    .force(
      "collide",
      forceCollide<(typeof discs)[number]>((disc) => disc.radius + 14).iterations(4),
    )
    .tick(300)
  return new Map(discs.map((disc) => [disc.id, [disc.x, disc.y]]))
}
