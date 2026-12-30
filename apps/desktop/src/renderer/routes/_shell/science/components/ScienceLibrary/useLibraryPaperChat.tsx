import { Button } from "@pi-lab/ui"
import { useMutation } from "@tanstack/react-query"
import { type ReactNode, useState } from "react"
import type { LibraryPaper } from "../../../../../../main/trpc/science/library"
import { useTranslate } from "../../../../../i18n/language"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import { useCurrentProject } from "../../../../../preferences/preferences"
import { SetupActionDialog } from "../../../../../setup/SetupActionDialog"
import { useTRPCClient } from "../../../../../trpc/react"
import { type ChatPaper, usePaperChat } from "../../../components/usePaperChat"

/**
 * "Chat with agent" on a Library paper: the session opens in the current project, or in one
 * the user picks when there is none on the Library's machine. Only that machine's projects can
 * read its files.
 */
export function useLibraryPaperChat(): {
  start: (paper: LibraryPaper) => void
  pending: boolean
  popups: ReactNode
} {
  const t = useTranslate()
  const client = useTRPCClient()
  const [currentProject] = useCurrentProject()
  const chat = usePaperChat()
  const [choosing, setChoosing] = useState<{
    paper: ChatPaper
    projects: { id: string; name: string }[]
  } | null>(null)
  const [projectId, setProjectId] = useState("")
  const prepare = useMutation({
    mutationFn: async ({ id, title, authors, year, url, doi }: LibraryPaper) => {
      const [file, projects] = await Promise.all([
        client.science.library.resolveFile.query({ itemId: id }),
        client.projects.list.query(),
      ])
      if (!file.ok && file.reason !== "no-local-file") throw new Error(file.message)
      const link = url ?? (doi && `https://doi.org/${doi}`)
      const source = file.ok ? { file: file.path } : link ? { link } : null
      if (!source) throw new Error(t("This item has no local copy and no web address."))
      return { paper: { title, authors, year, source }, projects }
    },
    onSuccess: ({ paper, projects }) => {
      if (projects.some((project) => project.id === currentProject))
        return chat.start(currentProject, paper)
      setProjectId("")
      setChoosing({ paper, projects })
    },
  })
  const close = () => setChoosing(null)
  return {
    start: prepare.mutate,
    pending: prepare.isPending || chat.pending,
    popups: (
      <>
        {chat.notice}
        {prepare.error && (
          <WindowNotice
            key={prepare.submittedAt}
            role="alert"
            testId="library-chat-error"
            message={prepare.error.message}
          />
        )}
        {choosing && (
          <SetupActionDialog title={t("Chat with agent")} pending={false} onClose={close}>
            <form
              data-testid="library-chat-project"
              className="flex flex-col gap-3 text-xs"
              onSubmit={(event) => {
                event.preventDefault()
                close()
                chat.start(projectId, choosing.paper)
              }}
            >
              {currentProject && (
                <p>
                  {t(
                    "The current project is not on this machine, so its agent cannot read this paper. Choose a project on this machine.",
                  )}
                </p>
              )}
              {choosing.projects.length ? (
                <select
                  aria-label={t("Choose a project")}
                  className="h-8 w-full rounded-md border border-border bg-background px-2"
                  value={projectId}
                  onChange={(event) => setProjectId(event.target.value)}
                >
                  <option value="">{t("Choose a project")}</option>
                  {choosing.projects.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              ) : (
                <p>{t("No projects yet.")}</p>
              )}
              <div className="flex justify-end gap-2">
                <Button type="button" size="sm" variant="outline" onClick={close}>
                  {t("Cancel")}
                </Button>
                <Button type="submit" size="sm" disabled={!projectId}>
                  {t("Start agent")}
                </Button>
              </div>
            </form>
          </SetupActionDialog>
        )}
      </>
    ),
  }
}
