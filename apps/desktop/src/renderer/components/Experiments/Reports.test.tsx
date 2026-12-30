import { QueryClient } from "@tanstack/react-query"
import { expect, test, vi } from "vitest"
import type { ExperimentItem } from "../../../shared/experimentPanel"
import type { ExperimentReport } from "../../../shared/experimentReports"
import { AppProviders } from "../../providers/AppProviders"
import { createFakeTrpcClient } from "../../test/fakeTrpcClient"
import { fireEvent, render, screen, within } from "../../test/render"
import { ReportChart } from "./ReportChart"
import { Reports } from "./Reports"

/** Simulate two experiments with a shared metric and the same run name. */
function mount() {
  function fixture(id: string, loss: number): ExperimentItem {
    return {
      id,
      title: id,
      server: "local",
      status: "RUNNING",
      parents: [],
      command: "",
      code: "",
      branch: "",
      commit: "",
      parentBranch: "",
      created: "",
      description: "",
      runs: [
        {
          name: "run1",
          status: "RUNNING",
          server: "",
          mtime: 0,
          startedAt: null,
          finishedAt: null,
          duration: null,
          phases: [],
          result: "",
          metrics: [{ name: "loss", steps: [1, 2], values: [loss, 0.3] }],
          command: "",
          code: "",
          branch: "",
          commit: "",
        },
      ],
    }
  }
  const item = fixture("trial", 0.1)
  const other = fixture("base", 0.2)
  const reports: ExperimentReport[] = []
  const save = vi.fn((input: unknown) => {
    const { report } = input as { report: ExperimentReport }
    reports.push(report)
    return report
  })
  const imported = {
    id: "copy",
    title: "Imported",
    experiments: ["trial"],
    figures: [{ kind: "note", title: "Observations", metric: "", width: 2, text: "Early plateau" }],
  }
  const client = createFakeTrpcClient({
    "science.experiments.panel": (input) => ({
      experiments: (input as { id?: string }).id ? [other] : [item, other],
      warnings: [],
    }),
    "science.experiments.listReports": () => [...reports],
    "science.experiments.saveReport": save,
    "science.experiments.reportSources": () => ["results/trial/report.html"],
    "science.experiments.importReport": () => ({
      report: imported,
      warnings: ["Skipped one chart"],
    }),
  })
  const cache = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } })
  const show = () =>
    render(
      <AppProviders client={client} queryClient={cache}>
        <Reports projectId="project" item={item} />
      </AppProviders>,
    )
  const view = show()
  return { save, show, view }
}

test("report editor compares runs in multiple experiments and saves the layout without data (fixture IPC)", async () => {
  const { save } = mount()
  fireEvent.change(screen.getByTestId("report-title"), { target: { value: "Comparison" } })
  fireEvent.click(await screen.findByTestId("report-include-base"))
  fireEvent.click(screen.getByTestId("report-add-figure"))
  const card = within(screen.getByTestId("report-figure-0"))
  expect(await card.findByText("base / run1")).toBeTruthy()
  expect(card.getByText("trial / run1")).toBeTruthy()
  fireEvent.change(card.getByLabelText("Figure type"), { target: { value: "table" } })
  fireEvent.change(card.getByLabelText("Statistic"), { target: { value: "min" } })
  fireEvent.change(card.getByLabelText("Width"), { target: { value: "3" } })
  expect(card.getByText("0.2")).toBeTruthy()
  expect(card.getByText("0.1")).toBeTruthy()
  fireEvent.click(screen.getByTestId("report-save"))
  await screen.findByRole("option", { name: "Comparison" })
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      report: expect.objectContaining({
        experiments: ["trial", "base"],
        figures: [
          expect.objectContaining({ kind: "table", metric: "loss", stat: "min", width: 3 }),
        ],
      }),
    }),
  )
  expect(JSON.stringify(save.mock.calls)).not.toContain("run1")
  fireEvent.click(screen.getByTestId("report-new"))
  expect(screen.queryByTestId("report-figure-0")).toBeNull()
})

test("report editor imports HTML as an editable draft and surfaces skipped figures (fixture IPC)", async () => {
  const { save } = mount()
  fireEvent.click(screen.getByTestId("report-import"))
  await screen.findByRole("option", { name: "results/trial/report.html" })
  fireEvent.change(await screen.findByLabelText("Report file"), {
    target: { value: "results/trial/report.html" },
  })
  fireEvent.click(screen.getByTestId("report-import-apply"))
  expect(await screen.findByText("Skipped one chart")).toBeTruthy()
  expect(screen.getByDisplayValue("Early plateau")).toBeTruthy()
  expect(save).not.toHaveBeenCalled()
})

test("report charts keep finite history but show NaN instead of an earlier value for the latest sample", () => {
  const items = [
    {
      id: "trial",
      runs: [
        {
          name: "run1",
          metrics: [{ name: "loss", steps: [1, 2], values: [0.3, 0.2], hasNaN: true }],
        },
      ],
    },
  ]
  const figure = { title: "Loss", metric: "loss", text: "", width: 2 as const }
  const chart = render(<ReportChart items={items} figure={{ ...figure, kind: "curve" }} />)
  expect(screen.getByText("NaN")).toBeTruthy()
  expect(chart.container.querySelector("path.recharts-line-curve")).toBeTruthy()
  chart.rerender(<ReportChart items={items} figure={{ ...figure, kind: "bar", stat: "last" }} />)
  expect(screen.getByText("NaN")).toBeTruthy()
  expect(chart.container.querySelector("path.recharts-rectangle")).toBeNull()
  chart.rerender(<ReportChart items={items} figure={{ ...figure, kind: "table" }} />)
  expect(screen.getByText("NaN")).toBeTruthy()
  chart.rerender(<ReportChart items={items} figure={{ ...figure, kind: "table", stat: "min" }} />)
  expect(screen.getByText("0.2")).toBeTruthy()
})

test("report editor restores unsaved edits after leaving the workspace and clearing inactive queries", async () => {
  const { show, view } = mount()
  fireEvent.change(screen.getByTestId("report-title"), { target: { value: "Before switch" } })
  fireEvent.click(screen.getByTestId("report-add-figure"))
  await screen.findByTestId("report-figure-0")
  view.unmount()
  await new Promise((resolve) => setTimeout(resolve, 20))
  show()
  expect(screen.getByDisplayValue("Before switch")).toBeTruthy()
  expect(screen.getByTestId("report-figure-0")).toBeTruthy()
  fireEvent.click(screen.getByTestId("report-new"))
  fireEvent.click(screen.getByText("Discard changes"))
  expect(screen.queryByTestId("report-figure-0")).toBeNull()
})
