import { QueryClient } from "@tanstack/react-query"
import { StrictMode } from "react"
import { expect, test, vi } from "vitest"
import type { ExperimentItem, ExperimentRun } from "../../../shared/experimentPanel"
import { AppProviders } from "../../providers/AppProviders"
import { createFakeTrpcClient } from "../../test/fakeTrpcClient"
import { fireEvent, render, screen, waitFor } from "../../test/render"
import { Curves } from "./Curves"

const save = vi.hoisted(() => vi.fn(async (_input: { relPath: string; dataUrl: string }) => {}))
vi.mock("../../trpc/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../trpc/client")>()),
  desktopIpc: () => ({ desktop: { savePlot: { mutate: save } } }),
}))

function run(name: string, steps: number[], values: number[]): ExperimentRun {
  return {
    name,
    status: "RUNNING",
    server: "local",
    startedAt: null,
    finishedAt: null,
    mtime: 1,
    duration: null,
    phases: [],
    result: "",
    metrics: [{ name: "loss", steps, values }],
    branch: "",
    commit: "",
    command: "",
    code: "",
  }
}
const item: ExperimentItem = {
  id: "trial",
  title: "Trial",
  description: "",
  status: "RUNNING",
  parents: [],
  server: "local",
  branch: "",
  commit: "",
  parentBranch: "",
  created: "",
  command: "",
  code: "",
  runs: [run("one", [1, 2, 3], [2, 4, 6]), run("two", [1, 3], [4, 8])],
}

test("live curve comparison overlays runs and exports a smoothed mean and band at measured steps (fixture IPC)", async () => {
  const client = createFakeTrpcClient({})
  const queryClient = new QueryClient()
  const view = (data: ExperimentItem) => (
    <AppProviders client={client} queryClient={queryClient}>
      <Curves projectId="project" item={data} />
    </AppProviders>
  )
  const { rerender } = render(view(item))
  const chart = screen.getByTestId("curve-chart")
  const lines = () => chart.querySelectorAll("path.recharts-line-curve").length
  await waitFor(() => expect(lines()).toBe(2))
  fireEvent.click(screen.getByRole("checkbox", { name: "two" }))
  await waitFor(() => expect(lines()).toBe(1))
  fireEvent.click(screen.getByRole("checkbox", { name: "two" }))
  fireEvent.change(screen.getByLabelText("Smoothing"), { target: { value: "0.5" } })
  fireEvent.change(screen.getByLabelText("Aggregation"), { target: { value: "mean" } })
  fireEvent.change(screen.getByLabelText("Band"), { target: { value: "std" } })
  await waitFor(() => expect(chart.querySelector("path.recharts-area-area")).toBeTruthy())
  expect(lines()).toBe(1)
  fireEvent.click(screen.getByRole("button", { name: "Export CSV" }))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  const file = save.mock.calls[0]?.[0]
  expect(file?.relPath).toMatch(/\.csv$/)
  const csv = Buffer.from(file?.dataUrl.split(",")[1] ?? "", "base64").toString()
  expect(csv).toContain("loss,Mean,2,3,1,3,3")
  expect(csv).toContain("loss,Mean,3,5.25,2,4.5,6")
  rerender(
    <StrictMode>
      {view({ ...item, runs: [...item.runs, run("three", [1, 3], [2, 2])] })}
    </StrictMode>,
  )
  expect(screen.getByRole("checkbox", { name: "three" })).toBeTruthy()
  expect(screen.getByTestId("curve-aggregate")).toHaveProperty("value", "mean")
  fireEvent.click(screen.getByRole("button", { name: "Export SVG" }))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
  const svg = Buffer.from(save.mock.calls[1]?.[0].dataUrl.split(",")[1] ?? "", "base64").toString()
  expect(svg).toContain("loss")
  expect(svg).toContain("Mean")
  expect(svg).toContain("recharts-line-curve")
})

test("live curve comparison uses a pointwise Student t interval and omits the band for a single sample (fixture IPC)", async () => {
  save.mockClear()
  render(
    <AppProviders client={createFakeTrpcClient({})} queryClient={new QueryClient()}>
      <Curves projectId="project" item={item} />
    </AppProviders>,
  )
  fireEvent.change(screen.getByLabelText("Aggregation"), { target: { value: "mean" } })
  fireEvent.change(screen.getByLabelText("Band"), { target: { value: "confidence" } })
  fireEvent.click(screen.getByRole("button", { name: "Export CSV" }))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  const csv = Buffer.from(save.mock.calls[0]?.[0].dataUrl.split(",")[1] ?? "", "base64").toString()
  const sample = csv.split("\r\n")[1]?.split(",")
  // Two values (2 and 4) give mean 3 and a standard error of 1.
  expect(Number(sample?.[5])).toBeCloseTo(3 - Math.tan(0.475 * Math.PI), 6)
  expect(Number(sample?.[6])).toBeCloseTo(3 + Math.tan(0.475 * Math.PI), 6)
  expect(csv).toContain("loss,Mean,2,4,1,,")
})
