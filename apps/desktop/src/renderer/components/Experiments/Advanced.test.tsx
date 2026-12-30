import { expect, test } from "vitest"
import type { ExperimentItem, ExperimentRun } from "../../../shared/experimentPanel"
import { fireEvent, render, screen, within } from "../../test/render"
import { Advanced } from "./Advanced"

const base = { server: "", branch: "", commit: "", command: "", code: "", status: "COMPLETED" }
/** Repeated settings across seeds exercise aggregation and tied parameter ranks. */
function trial(losses: number[]): ExperimentItem {
  const runs: ExperimentRun[] = losses.map((end, i) => ({
    ...base,
    name: `seed-${i}`,
    startedAt: null,
    finishedAt: null,
    mtime: 0,
    duration: null,
    phases: [],
    result: "",
    config: { batch: "16", rate: i < 2 ? "0.1" : "0.2", optimizer: i < 2 ? "Adam" : "SGD" },
    metrics: [
      { name: "loss", steps: [1, 2], values: [10, end] },
      { name: "score", steps: [1], values: [1] },
    ],
  }))
  return {
    ...base,
    id: "trial",
    title: "Trial",
    description: "",
    parents: [],
    parentBranch: "",
    created: "",
    runs,
  }
}

test("advanced analysis compares repeated settings and switches between distributions and parallel axes", () => {
  render(<Advanced projectId="p" item={trial([1, 3, 5, 7])} />)
  const heatmap = within(screen.getByTestId("advanced-heatmap"))
  expect(heatmap.getByText("2")).toBeTruthy()
  expect(heatmap.getByText("6")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Distribution" }))
  expect(screen.getByTestId("advanced-distribution").getAttribute("aria-label")).toContain(
    "Median 4",
  )
  fireEvent.click(screen.getByRole("button", { name: "Parallel coordinates" }))
  const parallel = screen.getByTestId("advanced-parallel")
  expect(parallel.querySelectorAll("polyline")).toHaveLength(4)
  expect(parallel.textContent).toContain("rate")
  expect(parallel.textContent).not.toContain("batch")
})

test("advanced analysis ranks numeric and categorical associations, and excludes constant outcomes", () => {
  render(<Advanced projectId="p" item={trial([1, 3, 5, 7])} />)
  fireEvent.click(screen.getByRole("button", { name: "Parameter importance" }))
  const chart = within(screen.getByTestId("advanced-importance"))
  expect(chart.getByText("optimizer")).toBeTruthy()
  expect(chart.getByText("rate")).toBeTruthy()
  expect(chart.getAllByText("0.8944")).toHaveLength(2)
  fireEvent.change(screen.getByTestId("advanced-metric"), { target: { value: "score" } })
  expect(screen.getByText(/varying metric/i)).toBeTruthy()
})

test("advanced analysis still shows all runs by default when configurations are missing or disjoint", () => {
  const item = trial([1, 2, 3, 4, 5])
  for (const [i, run] of item.runs.entries()) {
    run.config =
      i < 2 ? { rate: String(i) } : i < 4 ? { optimizer: i === 2 ? "Adam" : "SGD" } : undefined
  }
  render(<Advanced projectId="p" item={item} />)
  const heatmap = within(screen.getByTestId("advanced-heatmap"))
  expect(heatmap.getByText("seed-4")).toBeTruthy()
  expect(heatmap.getByText("5")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Parallel coordinates" }))
  expect(screen.getByTestId("advanced-parallel").querySelectorAll("polyline")).toHaveLength(2)
  expect(screen.getByText(/Runs missing selected parameters/)).toBeTruthy()
})
