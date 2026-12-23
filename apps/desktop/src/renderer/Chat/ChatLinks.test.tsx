import { fireEvent, render, screen } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { AppProviders } from "../providers/AppProviders"
import { createFakeTrpcClient } from "../test/fakeTrpcClient"
import { ChatLinks } from "./ChatLinks"

const navigate = vi.fn()
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }))

/** Mocked server and router. Both forms of history link to this chat's work only. */
test("a live chat points to its task file and grouped experiment without linking another chat's runs", async () => {
  const chat = {
    chatId: "one",
    projectId: "p",
    title: "Control",
    agentId: "codex",
    agentLabel: "Codex",
    lastActivity: 20,
    savedSize: 100,
  }
  const client = createFakeTrpcClient({
    "server.hello": () => ({ capabilities: ["chat-links"] }),
    "chat.chatTasks": () => [{ relPath: "notes/TODO.md", taskId: "sample" }],
    "science.analysis.listFiles": () => ({
      groups: [
        {
          files: [
            { group: "batch", experiment: "a" },
            { group: "batch", experiment: "b" },
          ],
        },
      ],
    }),
    "chat.experimentChats": () => [
      { experiment: "batch/a", chat, source: "found" },
      { experiment: "batch/b", chat: { ...chat, chatId: "two" }, source: "recorded" },
    ],
  })
  render(
    <AppProviders client={client}>
      <ChatLinks
        history={{ chat, continuedFrom: null, continuedTo: [], usageLimit: false }}
        onOpen={vi.fn()}
        visible
      />
    </AppProviders>,
  )
  fireEvent.click(await screen.findByTestId("chat-task-link"))
  expect(navigate).toHaveBeenCalledWith({
    to: "/science/tasks",
    search: {
      projectId: "p",
      taskRelPath: "notes/TODO.md",
      taskId: "sample",
    },
  })
  fireEvent.click(await screen.findByTestId("chat-experiment-link"))
  expect(navigate).toHaveBeenCalledWith({
    to: "/science/analysis",
    search: {
      projectId: "p",
      experiment: "batch/a",
    },
  })
})
