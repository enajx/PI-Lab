import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import type { ProjectZoteroFile } from "../../shared/projectZotero"
import { AppProviders } from "../providers/AppProviders"
import { createFakeTrpcClient } from "../test/fakeTrpcClient"
import { ThreadBody } from "./ThreadsPanel"

const files: ProjectZoteroFile[] = [
  {
    title: "A tidal survey",
    authors: ["Mel Song"],
    year: 2019,
    filename: "bay.pdf",
    collection: "Geography",
    path: "/study/zotero/bay.pdf",
  },
  {
    title: "Cloud layers",
    authors: ["Alex Smith", "Nora Lee"],
    year: 2025,
    filename: "rain map.pdf",
    collection: "Weather",
    path: "/study/zotero/rain map.pdf",
  },
]

/** Exercise project threads through the real tRPC client and an in-memory server. */
async function mount(sessionId: string, links: ProjectZoteroFile[] | Error) {
  const onSubmit = vi.fn(() => ({ status: "sent" }))
  const load = vi.fn(async () => {
    if (links instanceof Error) throw links
    return { files: links }
  })
  const client = createFakeTrpcClient({
    "server.hello": () => ({ capabilities: ["project-zotero"] }),
    "science.library.projectZotero": load,
    "settings.get": () => ({ editor: {} }),
    "chat.view": () => ({ supported: true, state: "ready", items: [] }),
    "chat.send": onSubmit,
    "chat.structuredView": () => ({
      controls: { type: "controls", current: {} },
      queued: [],
      prompts: [],
      interrupted: [],
      working: true,
      page: { items: [], cursor: 0 },
    }),
    "chat.structuredCommand": onSubmit,
    "sessions.threadModel": () => null,
  })
  const view = render(
    <AppProviders client={client}>
      <ThreadBody
        projectId="study"
        child={null}
        session={{
          sessionId,
          projectId: "study",
          projectName: "Study",
          agentId: "agent",
          workspaceId: null,
          origin: "project",
          state: "working",
        }}
      />
    </AppProviders>,
  )
  await waitFor(() => expect(load).toHaveBeenCalledWith({ projectId: "study" }))
  const box = screen.getByTestId<HTMLTextAreaElement>("chat-input")
  return { box, onSubmit, unmount: view.unmount }
}

test("Chat Zotero search matches file metadata and inserts a quoted link at the caret without sending", async () => {
  const { box, onSubmit } = await mount("session", files)
  const before = "Read @CLOUD Lee 2025 RAIN weather"
  fireEvent.change(box, {
    target: {
      value: `${before} today`,
      selectionStart: before.length,
      selectionEnd: before.length,
    },
  })
  expect(screen.getByRole("option").textContent).toContain("Cloud layers")
  fireEvent.keyDown(box, { key: "Enter" })
  const inserted = 'Read "/study/zotero/rain map.pdf"'
  expect(box.value).toBe(`${inserted} today`)
  expect(box.selectionStart).toBe(inserted.length)
  expect(onSubmit).not.toHaveBeenCalled()
  expect(screen.queryByRole("listbox")).toBeNull()
})

test("Chat Zotero search supports arrows, Tab, dismissal and clicking a result", async () => {
  const { box, onSubmit } = await mount("session", files)
  fireEvent.change(box, { target: { value: "Read @" } })
  fireEvent.keyDown(box, { key: "ArrowDown" })
  expect(screen.getByRole("option", { selected: true }).textContent).toContain("Cloud layers")
  fireEvent.keyDown(box, { key: "Tab" })
  expect(box.value).toBe('Read "/study/zotero/rain map.pdf"')
  fireEvent.change(box, { target: { value: "@" } })
  fireEvent.keyDown(box, { key: "Escape" })
  expect(screen.queryByRole("listbox")).toBeNull()
  expect(box.value).toBe("@")
  fireEvent.change(box, { target: { value: "@song" } })
  fireEvent.click(screen.getByRole("option"))
  expect(box.value).toBe('"/study/zotero/bay.pdf"')
  expect(onSubmit).not.toHaveBeenCalled()
})

test("Chat Zotero search leaves emails and projects without links alone", async () => {
  const { box, onSubmit, unmount } = await mount("session", files)
  fireEvent.change(box, { target: { value: "user@cloud" } })
  expect(screen.queryByRole("listbox")).toBeNull()
  fireEvent.keyDown(box, { key: "Enter" })
  expect(onSubmit).toHaveBeenCalledOnce()
  unmount()
  const empty = await mount("session", [])
  fireEvent.change(empty.box, { target: { value: "@cloud" } })
  expect(screen.queryByRole("listbox")).toBeNull()
  fireEvent.keyDown(empty.box, { key: "Enter" })
  expect(empty.onSubmit).toHaveBeenCalledOnce()
})

test("Chat Zotero search reports a failed query without intercepting native input", async () => {
  const { box, onSubmit } = await mount("session", new Error("Unable to read project links"))
  expect((await screen.findByRole("alert")).textContent).toContain("Unable to read project links")
  fireEvent.change(box, { target: { value: "@project" } })
  expect(screen.queryByRole("listbox")).toBeNull()
  fireEvent.keyDown(box, { key: "Enter" })
  expect(onSubmit).toHaveBeenCalledOnce()
})

test("Chat Zotero search in structured chat dismisses an unmatched query on Enter without queueing", async () => {
  const { box, onSubmit } = await mount("structured:session", files)
  fireEvent.change(box, { target: { value: "@missing" } })
  expect(screen.getByText("No matching files")).toBeTruthy()
  fireEvent.keyDown(box, { key: "Enter" })
  expect(onSubmit).not.toHaveBeenCalled()
  expect(screen.queryByRole("listbox")).toBeNull()
  expect(box.value).toBe("@missing")
  fireEvent.change(box, { target: { value: "@weather" } })
  fireEvent.keyDown(box, { key: "Enter" })
  expect(onSubmit).not.toHaveBeenCalled()
  expect(box.value).toBe('"/study/zotero/rain map.pdf"')
})
