import { QueryClient } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { describe, expect, test } from "vitest"
import { AppProviders } from "../../../../../../../providers/AppProviders"
import { createFakeTrpcClient } from "../../../../../../../test/fakeTrpcClient"
import { ResearchPanel } from "./ResearchPanel"

/**
 * Component test for the Research panel: mount it under the real
 * providers with a *faked* tRPC client (a real client over an in-memory link, so
 * no IPC/main process is needed). We assert the two behaviours that matter —
 * rendering a present RESEARCH.md as markdown, and the empty state when the file
 * is absent.
 *
 * The app test covers clicking into the live CodeMirror buffer and saving to disk.
 */

function renderPanel(read: (input: unknown) => { exists: boolean; content: string }) {
  // Retries off so an unexpected handler error surfaces immediately rather than
  // hanging the test behind backoff.
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const client = createFakeTrpcClient({
    "projects.getMainDocument": () => "RESEARCH.md",
    "files.read": (input) => {
      const result = read(input)
      return {
        status: result.exists ? "text" : "missing",
        baseline: { exists: result.exists, mtimeMs: 0, size: result.content.length },
        ...result,
      }
    },
  })
  return render(
    <AppProviders client={client} queryClient={queryClient}>
      <ResearchPanel workspaceId="ws-1" />
    </AppProviders>,
  )
}

describe("ResearchPanel", () => {
  test("renders RESEARCH.md content as markdown", async () => {
    renderPanel(() => ({
      exists: true,
      content: "# Findings\n\nThe effect was **significant**.",
    }))

    await waitFor(() => {
      expect(
        screen.getByTestId("panel-research").querySelector(".cm-md-heading-1")?.textContent,
      ).toContain("Findings")
    })
    expect(screen.getByText("significant").classList.contains("cm-md-strong")).toBe(true)
    expect(screen.queryByTestId("panel-research-empty")).toBeNull()
  })

  test("allows editing directly in rendered Markdown", async () => {
    renderPanel(() => ({ exists: true, content: "# Findings" }))

    const panel = await screen.findByTestId("panel-research")
    await waitFor(() => expect(panel.textContent).toContain("Findings"))
    const editor = panel.querySelector(".cm-content")
    expect(editor?.getAttribute("contenteditable")).toBe("true")
  })

  test("shows the empty state when RESEARCH.md is absent", async () => {
    renderPanel(() => ({ exists: false, content: "" }))

    await waitFor(() => {
      expect(screen.getByTestId("panel-research-empty")).toBeTruthy()
    })
    expect(screen.getByText("No RESEARCH.md yet")).toBeTruthy()
    expect(screen.queryByTestId("markdown")).toBeNull()
  })

  test("shows the empty state when RESEARCH.md exists but is blank", async () => {
    renderPanel(() => ({ exists: true, content: "   \n" }))

    await waitFor(() => {
      expect(screen.getByTestId("panel-research-empty")).toBeTruthy()
    })
  })

  test("passes the workspace id and RESEARCH.md path to files.read", async () => {
    let received: unknown
    renderPanel((input) => {
      received = input
      return { exists: false, content: "" }
    })

    await waitFor(() => {
      expect(received).toEqual({ workspaceId: "ws-1", relPath: "RESEARCH.md" })
    })
  })

  test("renders the project's selected main Markdown file", async () => {
    let received: unknown
    const client = createFakeTrpcClient({
      "projects.getMainDocument": () => "notes/Overview.md",
      "files.read": (input) => {
        received = input
        return {
          status: "text",
          exists: true,
          content: "# Overview",
          baseline: { exists: true, mtimeMs: 0, size: 10 },
        }
      },
    })
    render(
      <AppProviders
        client={client}
        queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ResearchPanel workspaceId="ws-1" />
      </AppProviders>,
    )

    await waitFor(() =>
      expect(screen.getByTestId("panel-research").textContent).toContain("Overview"),
    )
    expect(received).toEqual({ workspaceId: "ws-1", relPath: "notes/Overview.md" })
  })
})

test.each([
  "oversized",
  "binary",
])("rejected %s document shows size and reveal action (mocked IPC)", async (status) => {
  const revealed: unknown[] = []
  const client = createFakeTrpcClient({
    "projects.getMainDocument": () => "RESEARCH.md",
    "files.read": () => ({
      status,
      exists: true,
      size: 10_000_001,
      limit: 10_000_000,
      baseline: { exists: true, size: 10_000_001, mtimeMs: 1 },
    }),
    "files.reveal": (input) => {
      revealed.push(input)
    },
  })
  render(
    <AppProviders
      client={client}
      queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ResearchPanel workspaceId="ws-1" />
    </AppProviders>,
  )
  expect((await screen.findByTestId("panel-research-rejected")).textContent).toContain(
    "10,000,001 bytes",
  )
  expect(screen.queryByTestId("markdown")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Reveal in Finder" }))
  await waitFor(() => expect(revealed).toEqual([{ workspaceId: "ws-1", relPath: "RESEARCH.md" }]))
})
