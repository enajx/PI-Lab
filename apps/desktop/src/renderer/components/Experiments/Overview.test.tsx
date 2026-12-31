import { QueryClient } from "@tanstack/react-query"
import { beforeEach, expect, test, vi } from "vitest"
import { AppProviders } from "../../providers/AppProviders"
import { createFakeTrpcClient } from "../../test/fakeTrpcClient"
import { cleanup, fireEvent, render, screen, within } from "../../test/render"
import { Overview } from "./Overview"

const navigate = vi.hoisted(() => vi.fn())
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}))
beforeEach(() => {
  navigate.mockReset()
  window.localStorage.clear()
})

const row = {
  projectId: "p",
  project: "Weather",
  id: "a-run",
  title: "Does it rain?",
  status: "RUNNING",
  machine: "worker-1",
  command: "train.py",
  folder: "results/a-run",
  runs: 1,
  started: new Date(2026, 0, 5, 5, 43).getTime(),
  latest: 1000,
  description: "Trains a transformer on radar images",
  reports: ["results/a-run/report.html"],
  archived: false,
}
const other = {
  ...row,
  id: "b-run",
  title: "b-run",
  projectId: "q",
  project: "Climate",
  machine: "worker-2",
  runs: 12,
  started: null,
  latest: 2000,
  description: "",
  reports: ["results/b-run/report.html", "results/b-run/seed1/report.html"],
  status: "FAILED",
}

/** Show the table over a fixture server. */
async function show(handlers: Record<string, (input: never) => unknown>, warnings: string[]) {
  const onClose = vi.fn()
  const client = createFakeTrpcClient({
    "science.experiments.overview": () => ({
      rows: [row, other, { ...row, id: "c-run", archived: true }],
      warnings,
    }),
    ...handlers,
  })
  render(
    <AppProviders client={client} queryClient={new QueryClient()}>
      <Overview projectId="p" onClose={onClose} />
    </AppProviders>,
  )
  const table = within(await screen.findByRole("table"))
  const names = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .map((r) => r.querySelector("td")?.textContent)
  return { onClose, table, names }
}

test("experiments are named by ID, sorted by header clicks and found by title (fixture IPC)", async () => {
  const { table, names } = await show({}, [])
  expect(names()).toEqual(["b-run", "a-run"])
  expect(table.queryByText("Does it rain?")).toBeNull()
  const runs = table.getByRole("button", { name: "Runs" })
  fireEvent.click(runs)
  expect(names()).toEqual(["a-run", "b-run"])
  expect(table.getByRole("columnheader", { name: "Runs" }).getAttribute("aria-sort")).toBe(
    "ascending",
  )
  fireEvent.click(runs)
  expect(names()).toEqual(["b-run", "a-run"])
  fireEvent.click(table.getByRole("button", { name: "Experiment" }))
  expect(names()).toEqual(["a-run", "b-run"])
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "rain" } })
  expect(names()).toEqual(["a-run"])
})

test("a click on an experiment opens its folder in Analysis (fixture IPC)", async () => {
  const { table, onClose } = await show(
    {
      "science.experiments.overview": () => ({
        rows: [row, { ...other, folder: null }],
        warnings: [],
      }),
    },
    [],
  )
  fireEvent.click(table.getByRole("button", { name: "a-run" }))
  expect(navigate).toHaveBeenLastCalledWith({
    to: "/science/analysis",
    search: { projectId: "p", experiment: "a-run", folder: "results/a-run" },
  })
  expect(onClose).toHaveBeenCalled()
  // Without results, Analysis still opens on the project.
  fireEvent.click(table.getByRole("button", { name: "b-run" }))
  expect(navigate).toHaveBeenLastCalledWith({
    to: "/science/analysis",
    search: { projectId: "q", experiment: "b-run" },
  })
})

test("experiments do not open while the Analysis section is off (fixture IPC)", async () => {
  window.localStorage.setItem("pi-lab.sections.showAnalysis", "false")
  const { table } = await show({}, [])
  const name = table.getByRole("button", { name: "a-run" })
  expect(name.getAttribute("aria-disabled")).toBe("true")
  fireEvent.click(name)
  expect(navigate).not.toHaveBeenCalled()
  expect(name.title).toContain("Analysis is turned off")
  fireEvent.contextMenu(name)
  expect(screen.getByRole("menuitem", { name: "Open" })).toHaveProperty("disabled", true)
})

test("search matches word by word in the name and the description (fixture IPC)", async () => {
  const { names } = await show({}, [])
  const search = (value: string) =>
    fireEvent.change(screen.getByRole("searchbox"), { target: { value } })
  search("trnsf rdr")
  expect(names()).toEqual(["a-run"])
  search("b-rn")
  expect(names()).toEqual(["b-run"])
  // The letters are in the description, but in different words.
  search("trainsradar")
  expect(screen.getByText("No matching experiments.")).toBeTruthy()
})

test("report links open each report in Analysis (fixture IPC)", async () => {
  const { table, onClose } = await show({}, [])
  expect(table.getByRole("button", { name: "Report a-run: report.html" }).textContent).toBe(
    "Report",
  )
  expect(table.getByRole("button", { name: "Report b-run: report.html" }).textContent).toBe("1")
  const second = table.getByRole("button", { name: "Report b-run: seed1/report.html" })
  expect(second.textContent).toBe("2")
  fireEvent.click(second)
  expect(navigate).toHaveBeenCalledWith({
    to: "/science/analysis",
    search: {
      projectId: "q",
      experiment: "b-run",
      folder: "results/a-run",
      file: "results/b-run/seed1/report.html",
    },
  })
  expect(onClose).toHaveBeenCalled()
})

test("Started shows a date with two-digit parts, and a dash without one (fixture IPC)", async () => {
  await show({}, [])
  const cell = (name: string) =>
    screen.getByRole("button", { name }).closest("tr")?.querySelector('[data-column="started"]')
      ?.textContent
  expect(cell("a-run")).toMatch(/^\d\d\D+\d\d\D+26\D+05:43/)
  expect(cell("b-run")).toBe("–")
})

test("the pin menu hides columns, also when the view opens again (fixture IPC)", async () => {
  const { table } = await show({}, [])
  const header = (name: string) => table.queryByRole("columnheader", { name })
  fireEvent.click(table.getByRole("button", { name: "Machine" }))
  fireEvent.click(table.getByRole("button", { name: "Columns" }))
  const items = screen.getAllByRole("menuitemcheckbox")
  expect(items.map((item) => item.textContent)).toEqual([
    "Project",
    "Status",
    "Machine",
    "Runs",
    "Started",
    "Latest data",
    "Report",
    "Flag",
  ])
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Machine" }))
  expect(header("Machine")).toBeNull()
  expect(table.queryByText("worker-1")).toBeNull()
  cleanup()
  const again = await show({}, [])
  expect(again.table.queryByRole("columnheader", { name: "Machine" })).toBeNull()
  // The order no longer follows the hidden column.
  expect(again.names()).toEqual(["b-run", "a-run"])
  fireEvent.click(again.table.getByRole("button", { name: "Columns" }))
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Machine" }))
  expect(again.table.getByRole("columnheader", { name: "Machine" })).toBeTruthy()
})

test("a flag shows at once, and a click on the active flag removes it (fixture IPC)", async () => {
  const setFlag = vi.fn()
  const { table } = await show({ "science.experiments.setExperimentFlag": setFlag }, [])
  const flag = (name: string) => table.getByRole("button", { name })
  expect(flag("Star a-run").getAttribute("aria-pressed")).toBe("false")
  fireEvent.click(flag("Star a-run"))
  await vi.waitFor(() => expect(flag("Star a-run").getAttribute("aria-pressed")).toBe("true"))
  expect(setFlag).toHaveBeenLastCalledWith({ projectId: "p", id: "a-run", flag: "star" })
  fireEvent.click(flag("Question mark a-run"))
  await vi.waitFor(() =>
    expect(flag("Question mark a-run").getAttribute("aria-pressed")).toBe("true"),
  )
  expect(flag("Star a-run").getAttribute("aria-pressed")).toBe("false")
  expect(flag("Question mark b-run").getAttribute("aria-pressed")).toBe("false")
  fireEvent.click(flag("Question mark a-run"))
  await vi.waitFor(() =>
    expect(setFlag).toHaveBeenLastCalledWith({ projectId: "p", id: "a-run", flag: null }),
  )
})

test("experiments can be filtered by flag (fixture IPC)", async () => {
  const { names } = await show(
    {
      "science.experiments.overview": () => ({
        rows: [{ ...row, flag: "exclamation" }, other],
        warnings: [],
      }),
    },
    [],
  )
  fireEvent.click(screen.getByRole("button", { name: "Filter" }))
  fireEvent.change(screen.getByLabelText("Column"), { target: { value: "flag" } })
  fireEvent.click(within(screen.getByTestId("experiment-filter")).getByText("Exclamation mark"))
  expect(names()).toEqual(["a-run"])
})

test("filters test column values, must all match, and stay when the view opens again (fixture IPC)", async () => {
  const { names } = await show({}, [])
  fireEvent.click(screen.getByRole("button", { name: "Filter" }))
  fireEvent.click(screen.getByRole("button", { name: "RUNNING" }))
  expect(names()).toEqual(["a-run"])
  fireEvent.click(screen.getByRole("button", { name: "FAILED" }))
  expect(names()).toHaveLength(2)
  fireEvent.click(screen.getByRole("button", { name: "Add filter" }))
  fireEvent.change(screen.getAllByLabelText("Column")[1] as HTMLElement, {
    target: { value: "runs" },
  })
  fireEvent.change(screen.getAllByLabelText("Condition")[1] as HTMLElement, {
    target: { value: ">" },
  })
  fireEvent.change(screen.getByLabelText("value"), { target: { value: "5" } })
  expect(names()).toEqual(["b-run"])
  expect(JSON.parse(window.sessionStorage.getItem("pi-lab.experiments.view.window") ?? "")).toEqual(
    {
      project: "",
      sort: null,
      filters: [
        { field: "status", op: "is", values: ["RUNNING", "FAILED"] },
        { field: "runs", op: ">", values: ["5"] },
      ],
    },
  )
  fireEvent.click(screen.getByRole("button", { name: "Clear all" }))
  expect(names()).toHaveLength(2)
  fireEvent.change(screen.getByLabelText("Project"), { target: { value: "p" } })
  expect(names()).toEqual(["a-run"])
})

test.each([
  "button",
  "menu",
])("the %s opens the project's agent to go through the experiment (fixture IPC)", async (from) => {
  const start = vi.fn((_input: { prompt: string }) => ({ sessionId: "s", workspaceId: "w" }))
  const { table, onClose } = await show(
    {
      "agents.projectChoice": () => ({ agentId: "codex" }),
      "settings.get": () => ({ agents: {} }),
      "sessions.start": start as never,
    },
    [],
  )
  expect(table.queryByRole("button", { name: "Start b-run" })).toBeNull()
  if (from === "button") fireEvent.click(table.getByRole("button", { name: "Ask agent b-run" }))
  else {
    fireEvent.contextMenu(table.getByRole("button", { name: "b-run" }))
    expect(screen.queryByRole("menuitem", { name: "Start" })).toBeNull()
    fireEvent.click(screen.getByRole("menuitem", { name: "Ask agent" }))
  }
  await vi.waitFor(() => expect(navigate).toHaveBeenCalled())
  const input = start.mock.calls[0]?.[0]
  expect(input).toMatchObject({ projectId: "q", agentId: "codex", workspaceMode: "main" })
  expect(input?.prompt).toMatch(/^I'd like to go through this experiment together\./)
  for (const fact of ["b-run", "worker-2", "train.py"]) expect(input?.prompt).toContain(fact)
  expect(onClose).toHaveBeenCalled()
})

test("a right-click offers the usual actions (fixture IPC)", async () => {
  const reveal = vi.fn()
  const setArchived = vi.fn()
  const { table } = await show(
    {
      "workspaces.ensureMain": () => ({ id: "main" }),
      "files.reveal": reveal,
      "science.experiments.setExperimentArchived": setArchived,
    },
    [],
  )
  const openMenu = () => fireEvent.contextMenu(table.getByRole("button", { name: "a-run" }))
  openMenu()
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Open",
    "Ask agent",
    "Reveal in Finder",
    "Copy name",
    "Archive",
  ])
  fireEvent.click(screen.getByRole("menuitem", { name: "Reveal in Finder" }))
  await vi.waitFor(() =>
    expect(reveal).toHaveBeenCalledWith({ workspaceId: "main", relPath: "results/a-run" }),
  )
  openMenu()
  fireEvent.click(screen.getByRole("menuitem", { name: "Open" }))
  expect(navigate).toHaveBeenCalledWith({
    to: "/science/analysis",
    search: { projectId: "p", experiment: "a-run", folder: "results/a-run" },
  })
  openMenu()
  fireEvent.click(screen.getByRole("menuitem", { name: "Archive" }))
  await vi.waitFor(() =>
    expect(setArchived).toHaveBeenCalledWith({ projectId: "p", id: "a-run", archived: true }),
  )
})

test("archived experiments can be restored (fixture IPC)", async () => {
  const setArchived = vi.fn()
  const { names } = await show({ "science.experiments.setExperimentArchived": setArchived }, [])
  fireEvent.click(screen.getByRole("button", { name: "Archived" }))
  expect(names()).toEqual(["c-run"])
  fireEvent.click(screen.getByRole("button", { name: "Restore c-run" }))
  await vi.waitFor(() =>
    expect(setArchived).toHaveBeenCalledWith({ projectId: "p", id: "c-run", archived: false }),
  )
})

test("problems with results are announced once, in a notice that goes away (fixture IPC)", async () => {
  await show({}, ["Weather: results missing", "Weather: results missing"])
  const notice = await screen.findByTestId("experiment-warnings")
  expect(notice.textContent).toContain("Some results are unavailable (1)")
  expect(within(notice).getByTestId("notice-countdown")).toBeTruthy()
  await show({}, ["Weather: results missing"]).catch(() => undefined)
  expect(screen.getAllByTestId("experiment-warnings")).toHaveLength(1)
})
