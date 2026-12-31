import { QueryClient } from "@tanstack/react-query"
import { beforeEach, expect, test, vi } from "vitest"
import { AppProviders } from "../../providers/AppProviders"
import { createFakeTrpcClient } from "../../test/fakeTrpcClient"
import { fireEvent, render, screen } from "../../test/render"
import { ExperimentsList } from "./Experiments"

const navigate = vi.hoisted(() => vi.fn())
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}))
beforeEach(() => {
  navigate.mockReset()
  window.localStorage.clear()
})

const trial = {
  title: "Trial with more steps",
  id: "trial",
  status: "RUNNING",
  server: "worker",
  description: "Longer training",
  parents: ["base"],
  runs: [{ name: "new", status: "RUNNING", server: "worker" }],
  folder: "results/trial",
}

/** Show the project's list over a fixture server. */
function show() {
  const client = createFakeTrpcClient({
    "science.experiments.panel": () => ({
      experiments: [trial, { ...trial, title: "Baseline", id: "base", folder: undefined }],
      warnings: ["Snapshot unavailable"],
      resultsFolder: "results",
    }),
  })
  render(
    <AppProviders client={client} queryClient={new QueryClient()}>
      <ExperimentsList projectId="project" />
    </AppProviders>,
  )
}

test("the project's list opens an experiment's folder in Analysis and reports incomplete results (fixture IPC)", async () => {
  show()
  const opened = {
    to: "/science/analysis",
    search: { projectId: "project", experiment: "trial", folder: "results/trial" },
  }
  fireEvent.click(await screen.findByTestId("experiment-row-trial"))
  expect(navigate).toHaveBeenLastCalledWith(opened)
  expect(screen.queryByText("Trial with more steps")).toBeNull()
  expect(screen.getByTestId("experiment-warnings").textContent).toContain("Snapshot unavailable")
  fireEvent.click(screen.getByTestId("experiment-row-base"))
  expect(navigate).toHaveBeenLastCalledWith({
    to: "/science/analysis",
    search: { projectId: "project", experiment: "base" },
  })
  fireEvent.contextMenu(screen.getByTestId("experiment-row-trial"))
  fireEvent.click(screen.getByRole("menuitem", { name: "Open" }))
  expect(navigate).toHaveBeenLastCalledWith(opened)
})

test("the project's list does not open experiments while the Analysis section is off (fixture IPC)", async () => {
  window.localStorage.setItem("pi-lab.sections.showAnalysis", "false")
  show()
  const row = await screen.findByTestId("experiment-row-trial")
  expect(row.getAttribute("aria-disabled")).toBe("true")
  expect(row.title).toContain("Analysis is turned off")
  fireEvent.click(row)
  expect(navigate).not.toHaveBeenCalled()
})
