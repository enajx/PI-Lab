import { useQuery } from "@tanstack/react-query"
import { useInterfaceLanguage, useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { useTRPC } from "../trpc/react"
import type { PanelRoot } from "./NotesSidePanel"

/**
 * The list of notes under the panel's folder (the vault or a project), like
 * Linear's documents list: title, folder, author, created and updated, newest
 * change first. The author is the note's front matter `author:` (an agent
 * writes its name there), otherwise "You".
 */
export function NotesList({
  root,
  rootFailed,
  displayPath,
  onOpen,
}: {
  root: PanelRoot | null
  /** No folder to show: the default notes folder failed and no vault is open. */
  rootFailed: boolean
  displayPath: (path: string) => string
  onOpen: (path: string) => void
}) {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const trpc = useTRPC()
  const list = useQuery({
    ...trpc.notes.list.queryOptions({ dir: root?.dir ?? "/" }),
    enabled: root !== null,
  })
  const date = new Intl.DateTimeFormat(language, { dateStyle: "medium" })
  if (root === null && rootFailed)
    return (
      <p className="px-6 py-4 text-muted-foreground text-sm">
        {t("Open a vault to see its notes.")}
      </p>
    )
  if (root === null || list.isPending)
    return <p className="px-6 py-4 text-muted-foreground text-sm">{t("Loading…")}</p>
  if (list.isError)
    return <WindowNotice role="alert" testId="notes-list-error" message={list.error.message} />
  return (
    <div data-testid="notes-list" className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
      <p className="mb-3 text-muted-foreground text-xs">
        {root.kind === "project" ? root.label : displayPath(root.dir)}
      </p>
      {list.data.notes.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("No notes here yet.")}</p>
      ) : (
        <table className="w-full table-fixed text-sm">
          <thead>
            <tr className="border-border border-b text-left text-muted-foreground text-xs">
              <th className="py-1.5 pr-3 font-normal">{t("Title")}</th>
              <th className="w-48 py-1.5 pr-3 font-normal">{t("Author")}</th>
              <th className="w-32 py-1.5 pr-3 font-normal">{t("Created")}</th>
              <th className="w-32 py-1.5 font-normal">{t("Updated")}</th>
            </tr>
          </thead>
          <tbody>
            {list.data.notes.map((note) => {
              const folder = note.relPath.includes("/")
                ? note.relPath.slice(0, note.relPath.lastIndexOf("/"))
                : null
              return (
                <tr
                  key={note.path}
                  data-testid="notes-list-row"
                  onClick={() => onOpen(note.path)}
                  className="cursor-pointer border-border/60 border-b hover:bg-accent/60"
                >
                  <td className="truncate py-2 pr-3">
                    <span className="font-medium">{note.title}</span>
                    {folder ? (
                      <span className="ml-2 text-muted-foreground text-xs">{folder}</span>
                    ) : null}
                  </td>
                  <td
                    data-testid="notes-list-author"
                    className="truncate py-2 pr-3 text-muted-foreground"
                  >
                    {note.author ?? t("You")}
                  </td>
                  <td className="py-2 pr-3 text-muted-foreground">{date.format(note.createdMs)}</td>
                  <td className="py-2 text-muted-foreground">{date.format(note.updatedMs)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {list.data.skipped > 0 ? (
        <WindowNotice
          role="alert"
          testId="notes-list-skipped"
          message={`${t("Some folders could not be read and are left out:")} ${list.data.skipped}`}
        />
      ) : null}
      {list.data.truncated ? (
        <p className="mt-3 text-muted-foreground text-xs">
          {t("Only the first 2,000 notes found are listed; this folder has more.")}
        </p>
      ) : null}
    </div>
  )
}
