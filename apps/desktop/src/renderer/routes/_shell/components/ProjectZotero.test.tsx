import { QueryClient } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { AppProviders } from "../../../providers/AppProviders"
import { createFakeTrpcClient, type FakeHandlers } from "../../../test/fakeTrpcClient"
import { ProjectZoteroRow } from "./ProjectZotero"

const navigate = vi.hoisted(() => vi.fn())
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
  useLocation: () => true,
}))

/** Projects > 2024 > Tides, Projects > Dunes, and Methods, a collection with no children. */
const COLLECTIONS = [
  { key: "M", name: "Methods" },
  { key: "P", name: "Projects", subcollectionCount: 2 },
  { key: "Y", name: "2024", parentKey: "P", subcollectionCount: 1 },
  { key: "D", name: "Dunes", parentKey: "P" },
  { key: "T", name: "Tides", parentKey: "Y" },
]
const PAPER = {
  title: "Coastal survey",
  authors: ["Avery Moss"],
  year: 2024,
  filename: "survey.pdf",
  collection: "Tides",
  path: "/sample/zotero/Tides--Z-T/survey--FILE2345.pdf",
}

/** The project's Zotero row with `linked` collections, on a mocked server. */
function renderRow(linked: { key: string; name: string }[], extra: FakeHandlers) {
  const capabilities = ["project-zotero", "project-zotero-viewer", "zotero-collection-tree"]
  render(
    <AppProviders
      client={createFakeTrpcClient({
        "server.hello": () => ({ capabilities }),
        "science.library.getStatus": () => ({ connected: true, kind: "zotero" }),
        "science.library.listCollections": () => ({ ok: true, collections: COLLECTIONS }),
        "science.library.projectZotero": () => ({
          collections: linked,
          files: linked.length ? [PAPER] : [],
          missing: 2,
          indexPath: null,
        }),
        ...extra,
      })}
      queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ProjectZoteroRow projectId="p" showFiles />
    </AppProviders>,
  )
}

async function openPicker() {
  const open = await screen.findByTestId<HTMLButtonElement>("project-zotero-connect")
  await waitFor(() => expect(open.disabled).toBe(false))
  fireEvent.click(open)
  await screen.findByLabelText("Methods")
}
const checked = () =>
  screen
    .getAllByRole<HTMLInputElement>("checkbox")
    .filter((box) => box.checked)
    .map((box) => box.dataset.collectionKey)

test("a collection's name expands it, only its checkbox selects it, and a leaf's name selects it", async () => {
  renderRow([], {})
  await openPicker()
  expect(screen.queryByLabelText("Dunes")).toBeNull()
  const projects = screen.getByRole("button", { name: "Projects" })
  expect(projects.getAttribute("aria-expanded")).toBe("false")
  fireEvent.click(projects)
  expect(projects.getAttribute("aria-expanded")).toBe("true")
  expect(checked()).toEqual([])
  fireEvent.click(screen.getByText("Dunes"))
  fireEvent.click(screen.getByRole("checkbox", { name: "Projects" }))
  expect(checked()).toEqual(["P", "D"])
  fireEvent.click(projects)
  expect(screen.queryByRole("checkbox", { name: "Dunes" })).toBeNull()
})

test("search finds a collection at any depth and shows its parents", async () => {
  renderRow([], {})
  await openPicker()
  const search = screen.getByLabelText("Find a collection by name")
  fireEvent.change(search, { target: { value: "tid" } })
  const names = screen.getAllByRole("checkbox").map((box) => box.dataset.collectionKey)
  expect(names).toEqual(["P", "Y", "T"])
  // A found collection can still show its own subcollections.
  fireEvent.change(search, { target: { value: "proj" } })
  expect(screen.queryByLabelText("Dunes")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Projects" }))
  expect(screen.getByLabelText("Dunes")).toBeTruthy()
  fireEvent.change(search, { target: { value: "nothing" } })
  expect(screen.getByText("No matching collections")).toBeTruthy()
})

test("a linked collection starts checked with its parents open, and Disconnect is in the window", async () => {
  const save = vi.fn(() => ({ collections: [], files: [], missing: 0, indexPath: null }))
  renderRow([{ key: "T", name: "Tides" }], { "science.library.saveProjectZotero": save })
  await screen.findByTestId("project-zotero-refresh")
  const row = screen.getByTestId("project-zotero")
  expect(row.textContent).not.toMatch(/Disconnect|Local attachments|Skipped/)
  await openPicker()
  expect(checked()).toEqual(["T"])
  const dialog = screen.getByTestId("project-zotero-dialog")
  expect(dialog.textContent).not.toContain("symbolic links")
  fireEvent.click(within(dialog).getByText("Disconnect"))
  await waitFor(() => expect(save).toHaveBeenCalledWith({ projectId: "p", keys: [] }))
})

test("an older server's list says that subcollections need an update", async () => {
  renderRow([], { "server.hello": () => ({ capabilities: ["project-zotero"] }) })
  await openPicker()
  expect(screen.getByText("Update the PI Lab server to see subcollections.")).toBeTruthy()
})

test("Chat with agent starts the project's agent with the linked paper and opens the project", async () => {
  const start = vi.fn((_input: unknown) => ({ sessionId: "s1", workspaceId: "w1" }))
  renderRow([{ key: "T", name: "Tides" }], {
    "agents.projectChoice": () => ({ agentId: "gemini" }),
    "settings.get": () => ({ agents: { defaultAgentId: "codex" } }),
    "sessions.start": start,
  })
  fireEvent.contextMenu(await screen.findByTestId("project-zotero-file"))
  const items = screen.getAllByRole("menuitem")
  expect(items.map((item) => item.textContent)).toEqual(["Chat with agent", "Open in Library"])
  fireEvent.click(items[0] as Element)
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1))
  expect(start.mock.calls[0]?.[0]).toMatchObject({
    projectId: "p",
    agentId: "gemini",
    prompt: expect.stringContaining(PAPER.path),
  })
  await waitFor(() =>
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({
        params: { projectId: "p" },
        search: expect.objectContaining({ notificationSessionId: "s1" }),
      }),
    ),
  )
})

test("a failed start is shown", async () => {
  renderRow([{ key: "T", name: "Tides" }], {
    "agents.projectChoice": () => ({ agentId: "gemini" }),
    "settings.get": () => ({ agents: { defaultAgentId: "codex" } }),
    "sessions.start": () => {
      throw new Error("Gemini is not installed")
    },
  })
  fireEvent.contextMenu(await screen.findByTestId("project-zotero-file"))
  fireEvent.click(screen.getByText("Chat with agent"))
  expect(await screen.findByText("Gemini is not installed")).toBeTruthy()
})
