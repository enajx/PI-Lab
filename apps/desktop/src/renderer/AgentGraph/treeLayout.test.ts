import { expect, test } from "vitest"
import type { GraphNode, GraphProject, PastNode } from "./graphModel"
import { CELL, layoutTrees, relatives, type TreeLayout, treeScale } from "./treeLayout"

function node(id: string, parentId: string | null, linkIds: string[]): GraphNode {
  const kind = parentId === null ? "project" : "live"
  const open = { kind: "project", projectId: "p" } as const
  const rest = { state: "idle", stateKnown: true, agentId: "", agentLabel: "", open } as const
  return { id, kind, name: id, parentId, linkIds, ...rest }
}
const past = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, i) => ({ id: `past:${prefix}${i}` }) as PastNode)
/** A project with some agents; the first has subagents, and two share a branch. */
function project(id: string, agents: number, history: number): GraphProject {
  const live = Array.from({ length: agents }, (_, i) => node(`${id}${i}`, id, []))
  const below = [
    node(`${id}-sub1`, `${id}0`, []),
    node(`${id}-sub2`, `${id}0`, []),
    node(`${id}-deep`, `${id}-sub1`, []),
    node(`${id}-branch`, `${id}0`, [`${id}1`]),
  ]
  return { id, name: id, nodes: [node(id, null, []), ...live, ...below], past: past(history, id) }
}
const at = (layout: TreeLayout, id: string) => {
  const place = layout.places.get(id)
  if (!place) throw new Error(`No place for ${id}`)
  return place
}

test("every node sits below its parent, inside its project, and covers no other", () => {
  const graph = [project("a", 9, 60), project("b", 2, 0), project("c", 3, 900)]
  const layout = layoutTrees(graph, 1100, 700)
  for (const { id, nodes, past: sessions } of graph) {
    const area = layout.areas.find((one) => one.id === id)
    if (!area) throw new Error("No area")
    for (const row of nodes) {
      const place = at(layout, row.id)
      if (row.parentId) expect(place.y).toBeGreaterThan(at(layout, row.parentId).y)
      expect(place.x - CELL.left).toBeGreaterThanOrEqual(area.x)
      expect(place.x + CELL.right).toBeLessThanOrEqual(area.x + area.width)
      expect(place.y + CELL.below).toBeLessThanOrEqual(area.y + area.height)
    }
    expect(sessions.every((one) => layout.places.has(one.id))).toBe(true)
  }
  const boxes = [...layout.places].map(([id, { x, y }]) => {
    const icon = id.startsWith("past:")
    return {
      id,
      x: x - 14,
      y: y - 7,
      right: x + (icon ? 14 : CELL.right),
      bottom: y + (icon ? 7 : 26),
    }
  })
  for (const [i, a] of boxes.entries())
    for (const b of boxes.slice(i + 1))
      if (a.x < b.right && b.x < a.right && a.y < b.bottom && b.y < a.bottom)
        throw new Error(`${a.id} covers ${b.id}`)
})

test("each line starts at the node above and ends at the node below", () => {
  const layout = layoutTrees([project("a", 9, 60)], 1100, 700)
  // One per node with a parent, one per past session, one for the second agent on the branch.
  expect(layout.edges).toHaveLength(13 + 60 + 1)
  expect(layout.edges.filter((edge) => edge.extra).map(({ from, to }) => [from, to])).toEqual([
    ["a1", "a-branch"],
  ])
  for (const { from, to, path } of layout.edges) {
    const numbers = path.match(/-?[\d.]+/g)?.map(Number) ?? []
    expect(numbers[0]).toBe(at(layout, from).x)
    expect(numbers.at(-2)).toBe(at(layout, to).x)
    expect(numbers.at(-1)).toBeLessThan(at(layout, to).y)
  }
})

test("no line runs through an icon, also when agents in several rows share a branch", () => {
  const shared = project("a", 12, 30)
  const branch = shared.nodes.find((one) => one.id === "a-branch")
  if (!branch) throw new Error("No branch")
  branch.linkIds = shared.nodes.filter((one) => /^a[1-9]/.test(one.id)).map((one) => one.id)
  const layout = layoutTrees([shared, project("b", 2, 0)], 700, 900)
  expect(new Set(branch.linkIds.map((id) => at(layout, id).y)).size).toBeGreaterThan(1)
  for (const { from, to, path } of layout.edges) {
    const numbers = path.match(/-?[\d.]+/g)?.map(Number) ?? []
    const points = numbers.flatMap((x, i) => (i % 2 ? [] : [[x, numbers[i + 1] ?? 0] as const]))
    for (const [i, [x, y]] of points.entries()) {
      const [beforeX, beforeY] = points[i - 1] ?? [x, y]
      for (const [id, place] of layout.places) {
        const reach = id.startsWith("past:") ? 7 : 10
        const crosses =
          Math.max(x, beforeX) > place.x - reach &&
          Math.min(x, beforeX) < place.x + reach &&
          Math.max(y, beforeY) > place.y - reach &&
          Math.min(y, beforeY) < place.y + reach
        if (crosses) throw new Error(`The line from ${from} to ${to} runs through ${id}`)
      }
    }
  }
})

test("many projects use the shape of the view", () => {
  const graph = Array.from({ length: 8 }, (_, i) => project(`p${i}-`, 2, 0))
  const wide = layoutTrees(graph, 2400, 600)
  const tall = layoutTrees(graph, 700, 1600)
  expect(wide.width / wide.height).toBeGreaterThan(tall.width / tall.height)
  expect(treeScale(layoutTrees(graph.slice(0, 1), 2400, 1600), 2400, 1600)).toBe(1)
})

test("a choice lights the way up, what hangs below it, and nothing beside it", () => {
  const graph = [project("a", 3, 2), project("b", 2, 0)]
  expect([...relatives(graph, ["a-sub1"], true)].sort()).toEqual(["a", "a-deep", "a-sub1", "a0"])
  expect([...relatives(graph, ["a-sub1"], false)].sort()).toEqual(["a", "a-sub1", "a0"])
  // A shared branch belongs to both agents.
  expect([...relatives(graph, ["a-branch"], true)].sort()).toEqual(["a", "a-branch", "a0", "a1"])
  expect(relatives(graph, ["a"], true).size).toBe(8 + 2)
  expect([...relatives(graph, ["past:a1"], true)].sort()).toEqual(["a", "past:a1"])
})
