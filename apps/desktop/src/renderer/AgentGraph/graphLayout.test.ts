import { expect, test } from "vitest"
import { layoutProject, outlineProject, type Point, packProjects, placePast } from "./graphLayout"
import type { GraphNode } from "./graphModel"

type Row = Pick<GraphNode, "id" | "kind" | "parentId" | "linkIds">
const row = (id: string, kind: Row["kind"], parentId: string | null): Row => ({
  id,
  kind,
  parentId,
  linkIds: [],
})
/** A project with `agents` live agents, each with two subagents. */
function project(agents: number): Row[] {
  const rows = [row("hub", "project", null)]
  for (let i = 0; i < agents; i += 1) {
    rows.push(row(`a${i}`, "live", "hub"))
    rows.push(row(`s${i}`, "subagent", `a${i}`), row(`t${i}`, "subagent", `a${i}`))
  }
  return rows
}
/** Even-odd test over every loop. */
function inside(loops: Point[][], x: number, y: number): boolean {
  let hit = false
  for (const loop of loops)
    loop.forEach(([ax, ay], i) => {
      const [bx, by] = loop[(i + 1) % loop.length] ?? [0, 0]
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) hit = !hit
    })
  return hit
}

test("gives the same layout every time, without overlapping nodes", () => {
  const first = layoutProject("Sample", project(6), new Map())
  const again = layoutProject("Sample", project(6), new Map())
  expect(again.map(({ x, y }) => [x, y])).toEqual(first.map(({ x, y }) => [x, y]))
  first.forEach((a, i) => {
    for (const b of first.slice(i + 1))
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.r + b.r)
  })
})

test("a new agent leaves the others close to where they were", () => {
  const before = layoutProject("Sample", project(4), new Map())
  const known = new Map(before.map((node) => [node.id, [node.x, node.y] as const]))
  const after = new Map(
    layoutProject("Sample", project(5), known).map((node) => [node.id, node] as const),
  )
  for (const node of before) {
    const moved = after.get(node.id)
    if (!moved) throw new Error(`Lost ${node.id}`)
    expect(Math.hypot(moved.x - node.x, moved.y - node.y)).toBeLessThan(70)
  }
})

test("the area holds every node and past session, and stays inside its radius", () => {
  const nodes = layoutProject("Sample", project(5), new Map())
  const past = placePast(60, "Sample", nodes)
  const { loops, radius } = outlineProject(nodes, past)
  for (const [x, y] of [...nodes.map((node) => [node.x, node.y] as const), ...past])
    expect(inside(loops, x, y)).toBe(true)
  for (const [x, y] of loops.flat()) expect(Math.hypot(x, y)).toBeLessThan(radius + 14)
})

test("past sessions keep clear of live nodes, and the newest is nearest", () => {
  const nodes = layoutProject("Sample", project(5), new Map())
  const past = placePast(200, "Sample", nodes)
  for (const [x, y] of past)
    for (const node of nodes)
      expect(Math.hypot(node.x - x, node.y - y)).toBeGreaterThanOrEqual(node.r + 8)
  const [first, last] = [past[0], past.at(-1)]
  if (!first || !last) throw new Error("No places")
  expect(Math.hypot(...first)).toBeLessThan(Math.hypot(...last))
})

test("projects do not overlap", () => {
  const discs = [90, 60, 140, 45, 100].map((radius, i) => ({ id: `p${i}`, radius }))
  const places = packProjects(discs, new Map())
  discs.forEach((a, i) => {
    for (const b of discs.slice(i + 1)) {
      const [ax, ay] = places.get(a.id) ?? [0, 0]
      const [bx, by] = places.get(b.id) ?? [0, 0]
      expect(Math.hypot(ax - bx, ay - by)).toBeGreaterThan(a.radius + b.radius)
    }
  })
})
