import { QueryClient } from "@tanstack/react-query"
import { beforeEach, expect, test, vi } from "vitest"
import { AppProviders } from "../../providers/AppProviders"
import { createFakeTrpcClient } from "../../test/fakeTrpcClient"
import { fireEvent, render, screen, within } from "../../test/render"
import { Overview } from "./Overview"

const navigate = vi.hoisted(() => vi.fn())
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}))
beforeEach(() => navigate.mockReset())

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
  latest: 1000,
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
  latest: 2000,
  status: "FAILED",
}

/** Show the table over a fixture server. */
async function show(handlers: Record<string, (input: never) => unknown>, warnings: string[]) {
  const onOpen = vi.fn()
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
      <Overview projectId="p" onOpen={onOpen} onClose={onClose} />
    </AppProviders>,
  )
  const table = within(await screen.findByRole("table"))
  const names = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .map((r) => r.querySelector("td")?.textContent)
  return { onOpen, onClose, table, names }
}

test("experiments are named by ID, sorted by header clicks and found by title (fixture IPC)", async () => {
  const { table, names, onOpen, onClose } = await show({}, [])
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
  fireEvent.click(table.getByRole("button", { name: "a-run" }))
  expect(onOpen).toHaveBeenCalledWith("a-run")
  expect(onClose).toHaveBeenCalled()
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

test("Start asks the project's agent to run the experiment, except while it runs (fixture IPC)", async () => {
  const start = vi.fn((_input: { prompt: string }) => ({ sessionId: "s", workspaceId: "w" }))
  const { table, onClose } = await show(
    {
      "agents.projectChoice": () => ({ agentId: "codex" }),
      "settings.get": () => ({ agents: {} }),
      "sessions.start": start as never,
    },
    [],
  )
  expect((table.getByRole("button", { name: "Start a-run" }) as HTMLButtonElement).disabled).toBe(
    true,
  )
  fireEvent.click(table.getByRole("button", { name: "Start b-run" }))
  await vi.waitFor(() => expect(navigate).toHaveBeenCalled())
  const input = start.mock.calls[0]?.[0]
  expect(input).toMatchObject({ projectId: "q", agentId: "codex", workspaceMode: "main" })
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
    "Reports",
    "Ask agent",
    "Start",
    "Open in Analysis",
    "Reveal in Finder",
    "Copy name",
    "Archive",
  ])
  fireEvent.click(screen.getByRole("menuitem", { name: "Reveal in Finder" }))
  await vi.waitFor(() =>
    expect(reveal).toHaveBeenCalledWith({ workspaceId: "main", relPath: "results/a-run" }),
  )
  openMenu()
  fireEvent.click(screen.getByRole("menuitem", { name: "Open in Analysis" }))
  expect(navigate).toHaveBeenCalledWith({
    to: "/science/analysis",
    search: { projectId: "p", experiment: "a-run" },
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
