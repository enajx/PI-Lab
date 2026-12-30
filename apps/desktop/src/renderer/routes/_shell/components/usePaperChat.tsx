import type { ReactNode } from "react"
import { useProjectChat } from "./useProjectChat"

/** A paper to talk about: `file` is a path on the project's machine, used instead of the link. */
export interface ChatPaper {
  title: string
  authors: string[]
  year?: number
  source: { file: string } | { link: string }
}

/** The first message of the session. */
function paperPrompt({ title, authors, year, source }: ChatPaper): string {
  return [
    "I want to have a conversation to understand this paper and how it is relevant to this project.",
    [
      `Title: ${title}`,
      ...(authors.length ? [`Authors: ${authors.join(", ")}`] : []),
      ...(year ? [`Year: ${year}`] : []),
      "file" in source ? `File: ${source.file}` : `Link: ${source.link}`,
    ].join("\n"),
    "Read the paper first. Start with a short summary and its relevance to this project. Then wait for my questions.",
  ].join("\n\n")
}

/** "Chat with agent": start the project's agent, else the default one, on a paper and open it. */
export function usePaperChat(): {
  start: (projectId: string, paper: ChatPaper) => void
  pending: boolean
  notice: ReactNode
} {
  const chat = useProjectChat({ name: "paper-chat", onOpened: () => undefined })
  return {
    ...chat,
    start: (projectId, paper) =>
      chat.start({ projectId, label: paper.title, prompt: paperPrompt(paper) }),
  }
}
