import type { GraphNode, GraphProject } from "./graphModel"

type Point = readonly [x: number, y: number]

export interface TreeEdge {
  /** The node above and the node below. */
  from: string
  to: string
  /** SVG path data. */
  path: string
  /** A further link, such as a second agent on the same branch. */
  extra: boolean
}

export interface TreeArea {
  id: string
  x: number
  y: number
  width: number
  height: number
}

export interface TreeLayout {
  /** The middle of each icon, by node or past session id. */
  places: Map<string, { x: number; y: number }>
  edges: TreeEdge[]
  areas: TreeArea[]
  width: number
  height: number
}

/** Size of a node's cell: the icon, then two lines of text to its right. */
export const CELL = { left: 14, right: 154, below: 26 }
/** Past sessions are icons without text. */
export const PAST_CELL = { left: 14, right: 14, below: 10 }
/** From the bottom of one row to the icons of the next. */
const ROW_GAP = 50
const PAST_ROW_GAP = 26
/** How far above a row its horizontal lines run. */
const LIFT = 30
const PAST_LIFT = 18
/** Where a line leaves the icon above and reaches the icon below. */
const LINE_START = 14
const LINE_END = 15
const PAST_LINE_END = 10
const CORNER = 9
/** Space for the line down the left side of a group with several rows. */
const RAIL = 12
const GROUP_GAP = 16
/** Longer rows of nodes continue below: the widths to try. */
const ROW_WIDTHS = [900, 520, 1500] as const
const AREA_PADDING = 20
const AREA_GAP = 28
/** Distance of a detour from the edge of the project, and from the text above it. */
const SIDE = 10

/** Straight lines through the points, with round corners. */
function roundedPath(points: Point[]): string {
  const steps = points.filter(([x, y], i) => {
    const before = points[i - 1]
    return !before || before[0] !== x || before[1] !== y
  })
  // A point on the line between its neighbours is no corner.
  const turns = steps.filter(([x, y], i) => {
    const before = steps[i - 1]
    const after = steps[i + 1]
    if (!before || !after) return true
    return !(before[0] === x && after[0] === x) && !(before[1] === y && after[1] === y)
  })
  return turns
    .map(([x, y], i) => {
      const before = turns[i - 1]
      const after = turns[i + 1]
      if (!before) return `M${x} ${y}`
      if (!after) return `L${x} ${y}`
      const toward = ([toX, toY]: Point): string => {
        const length = Math.hypot(toX - x, toY - y)
        const share = Math.min(CORNER, length / 2) / length
        return `${x + (toX - x) * share} ${y + (toY - y) * share}`
      }
      return `L${toward(before)}Q${x} ${y} ${toward(after)}`
    })
    .join("")
}

/** A node with everything below it. */
interface Box {
  id: string
  width: number
  /** From the left side to the icon. */
  anchor: number
  /** From the icon to the bottom. */
  height: number
  put: (left: number, y: number) => void
}

/** Boxes in rows under one parent. */
interface Group {
  width: number
  height: number
  /** The first and last icon of the top row, from the left side. */
  ends: readonly [number, number]
  put: (left: number, y: number) => void
}

/**
 * Place every project as a tree from top to bottom, with the projects in rows
 * no wider than `maxWidth` and the nodes under one parent in rows no wider than
 * `rowWidth`. The same graph always gives the same picture.
 */
function placeTrees(graph: GraphProject[], maxWidth: number, rowWidth: number): TreeLayout {
  const places: TreeLayout["places"] = new Map()
  const edges: TreeEdge[] = []
  const areas: TreeArea[] = []
  /** The way from the line under the parent's row to each node. */
  const ways = new Map<string, Point[]>()

  const group = (boxes: Box[], limit: number, past: boolean): Group => {
    const rows: Box[][] = []
    let used = Number.POSITIVE_INFINITY
    for (const box of boxes) {
      if (used + box.width > limit) {
        rows.push([])
        used = 0
      }
      rows.at(-1)?.push(box)
      used += box.width
    }
    const rail = rows.length > 1 ? RAIL : 0
    const gap = past ? PAST_ROW_GAP : ROW_GAP
    const heights = rows.map((row) => Math.max(...row.map((box) => box.height)))
    const top = rows[0] ?? []
    const topWidth = top.reduce((sum, box) => sum + box.width, 0)
    const last = top.at(-1)
    return {
      width: rail + Math.max(...rows.map((row) => row.reduce((sum, box) => sum + box.width, 0))),
      height: heights.reduce((sum, height) => sum + height, 0) + gap * (rows.length - 1),
      ends: [
        rail + (top[0]?.anchor ?? 0),
        rail + topWidth - (last?.width ?? 0) + (last?.anchor ?? 0),
      ],
      put: (left, firstY) => {
        let y = firstY
        rows.forEach((row, i) => {
          const line = y - (past ? PAST_LIFT : LIFT)
          let x = left + rail
          for (const box of row) {
            const icon = x + box.anchor
            const end: Point = [icon, y - (past ? PAST_LINE_END : LINE_END)]
            ways.set(
              box.id,
              i === 0
                ? [[icon, firstY - LIFT], end]
                : [[left, firstY - LIFT], [left, line], [icon, line], end],
            )
            box.put(x, y)
            x += box.width
          }
          y += (heights[i] ?? 0) + gap
        })
      },
    }
  }

  const nodeBox = (
    node: GraphNode,
    children: ReadonlyMap<string, GraphNode[]>,
    past: Group | null,
  ): Box => {
    const below = (children.get(node.id) ?? []).map((child) => nodeBox(child, children, null))
    const groups = [
      ...(below.length > 0 ? [group(below, rowWidth, false)] : []),
      ...(past ? [past] : []),
    ]
    const starts = groups.map((_, i) =>
      groups.slice(0, i).reduce((sum, before) => sum + before.width + GROUP_GAP, 0),
    )
    const first = groups[0]?.ends[0] ?? CELL.left
    const last = (starts.at(-1) ?? 0) + (groups.at(-1)?.ends[1] ?? CELL.left)
    const anchor = Math.max(CELL.left, Math.round((first + last) / 2))
    const right = (starts.at(-1) ?? 0) + (groups.at(-1)?.width ?? 0)
    return {
      id: node.id,
      width: Math.max(anchor + CELL.right, right),
      anchor,
      height:
        CELL.below +
        (groups.length > 0 ? ROW_GAP + Math.max(...groups.map((one) => one.height)) : 0),
      put: (left, y) => {
        places.set(node.id, { x: left + anchor, y })
        groups.forEach((one, i) => {
          one.put(left + (starts[i] ?? 0), y + CELL.below + ROW_GAP)
        })
      },
    }
  }

  const addEdge = (from: string, to: string, extra: boolean, side: number) => {
    const start = places.get(from)
    const way = ways.get(to)
    if (!start || !way?.[0]) return
    const line = start.y + CELL.below + ROW_GAP - LIFT
    const [entryX, entryY] = way[0]
    // From another row the line goes along the left side of the project, past every icon.
    const detour: Point[] =
      line === entryY
        ? [
            [start.x, line],
            [entryX, line],
          ]
        : [
            [start.x, start.y + CELL.below + SIDE],
            [side, start.y + CELL.below + SIDE],
            [side, entryY],
          ]
    const path = roundedPath([[start.x, start.y + LINE_START], ...detour, ...way])
    edges.push({ from, to, path, extra })
  }

  let x = 0
  let y = 0
  let rowHeight = 0
  let width = 0
  for (const project of graph) {
    const root = project.nodes[0]
    if (!root) continue
    const children = new Map<string, GraphNode[]>()
    for (const node of project.nodes)
      if (node.parentId !== null)
        children.set(node.parentId, [...(children.get(node.parentId) ?? []), node])
    const pastBoxes = project.past.map(
      ({ id }): Box => ({
        id,
        width: PAST_CELL.left + PAST_CELL.right,
        anchor: PAST_CELL.left,
        height: PAST_CELL.below,
        put: (left, top) => places.set(id, { x: left + PAST_CELL.left, y: top }),
      }),
    )
    // Many past sessions make a block that is a bit wider than it is high.
    const columns = Math.max(8, Math.min(40, Math.ceil(Math.sqrt(pastBoxes.length) * 1.6)))
    const past =
      pastBoxes.length > 0
        ? group(pastBoxes, columns * (PAST_CELL.left + PAST_CELL.right), true)
        : null
    const box = nodeBox(root, children, past)
    const area = {
      width: box.width + 2 * AREA_PADDING,
      height: box.height + CELL.left + 2 * AREA_PADDING,
    }
    if (x > 0 && x + area.width > maxWidth) {
      x = 0
      y += rowHeight + AREA_GAP
      rowHeight = 0
    }
    areas.push({ id: project.id, x, y, ...area })
    const side = x + SIDE
    box.put(x + AREA_PADDING, y + AREA_PADDING + CELL.left)
    width = Math.max(width, x + area.width)
    rowHeight = Math.max(rowHeight, area.height)
    x += area.width + AREA_GAP
    for (const node of project.nodes) {
      if (node.parentId !== null) addEdge(node.parentId, node.id, false, side)
      for (const id of node.linkIds) addEdge(id, node.id, true, side)
    }
    for (const { id } of project.past) addEdge(root.id, id, false, side)
  }
  return { places, edges, areas, width, height: y + rowHeight }
}

/** The largest scale at which the whole tree fits in the view, never above its natural size. */
export function treeScale(layout: TreeLayout, width: number, height: number): number {
  return Math.min(1, width / Math.max(1, layout.width), height / Math.max(1, layout.height))
}

/** Try several widths and keep the picture that can be shown largest in the view. */
export function layoutTrees(graph: GraphProject[], width: number, height: number): TreeLayout {
  const [firstRow, ...otherRows] = ROW_WIDTHS
  let best = placeTrees(graph, width, firstRow)
  for (const rowWidth of [firstRow, ...otherRows])
    for (const factor of [1, 1.3, 1.7, 2.2, 3, 4, 6]) {
      const next = placeTrees(graph, width * factor, rowWidth)
      if (treeScale(next, width, height) > treeScale(best, width, height)) best = next
    }
  return best
}

/** The given nodes with everything above them up to the project and, if asked, everything below. */
export function relatives(
  graph: GraphProject[],
  ids: readonly string[],
  withBelow: boolean,
): Set<string> {
  const lit = new Set<string>()
  for (const { nodes, past } of graph) {
    const root = nodes[0]
    const starts = ids.filter(
      (id) => nodes.some((node) => node.id === id) || past.some((one) => one.id === id),
    )
    if (!root || starts.length === 0) continue
    const above = (node: GraphNode) => [...(node.parentId ? [node.parentId] : []), ...node.linkIds]
    const up = (id: string) => {
      if (lit.has(id)) return
      lit.add(id)
      const node = nodes.find((other) => other.id === id)
      if (node) for (const parent of above(node)) up(parent)
    }
    const seen = new Set<string>()
    const down = (id: string) => {
      if (seen.has(id)) return
      seen.add(id)
      for (const node of nodes) if (above(node).includes(id)) down(node.id)
      if (id === root.id) for (const one of past) seen.add(one.id)
    }
    for (const id of starts) {
      if (withBelow) down(id)
      up(id)
    }
    for (const id of seen) lit.add(id)
    lit.add(root.id)
  }
  return lit
}
