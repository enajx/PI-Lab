import { useQuery } from "@tanstack/react-query"
import { ClipboardCopy, Copy, Download, FolderSearch, Image as ImageIcon } from "lucide-react"
import { useMemo, useState } from "react"
import { createPortal } from "react-dom"
import type { Components } from "react-markdown"
import { FileActionMenu, type TreeMenuState } from "../Editor/components/FileTree/FileTreeManage"
import { useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { useTRPC } from "../trpc/react"
import { usePlotActions } from "./usePlotActions"

/** Keep the image mounted as replies stream in. Web images retain normal Markdown behaviour. */
export function useChatImage(sessionId: string, projectId: string | undefined): Components["img"] {
  return useMemo<Components["img"]>(() => {
    if (!projectId) return undefined
    return function ChatImage({ src, alt, title }) {
      if (typeof src !== "string" || !src) return alt
      if (/^(https?:)?\/\//i.test(src)) return <img src={src} alt={alt ?? ""} title={title} />
      return (
        <ChatPlot sessionId={sessionId} projectId={projectId} src={src} alt={alt} title={title} />
      )
    }
  }, [sessionId, projectId])
}

/** Only display file bytes checked and returned by the session's workspace. */
function ChatPlot({
  sessionId,
  projectId,
  src,
  alt,
  title,
}: {
  sessionId: string
  projectId: string
  src: string
  alt?: string
  title?: string
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const { data: plot, error: loadError } = useQuery(
    trpc.files.artefactImage.queryOptions({ sessionId, projectId, src }, { retry: false }),
  )
  const { run, remote, error } = usePlotActions()
  const [menu, setMenu] = useState<TreeMenuState | null>(null)
  if (!plot)
    return (
      <span className="text-muted-foreground" title={loadError?.message}>
        {alt || src}
      </span>
    )
  const close = () => setMenu(null)
  const item = (action: Parameters<typeof run>[0], label: string, icon: typeof Copy) => ({
    label,
    icon,
    testId: `plot-${action}`,
    run: () => {
      close()
      run(action, plot)
    },
  })
  const name = plot.relPath.split("/").at(-1) || plot.relPath
  return (
    <>
      <img
        src={plot.dataUrl}
        alt={alt || name}
        title={title ?? plot.relPath}
        className="max-w-full cursor-context-menu"
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setMenu({
            entry: { kind: "file", name, relPath: plot.relPath },
            x: event.clientX,
            y: event.clientY,
          })
        }}
      />
      {menu &&
        createPortal(
          <FileActionMenu
            testId="chat-plot-menu"
            menu={menu}
            onClose={close}
            groups={[
              [item("copy", t("Copy Image"), Copy), item("save", t("Save As…"), Download)],
              [
                ...(remote ? [] : [item("reveal", t("Reveal in Finder"), FolderSearch)]),
                item("path", t("Copy Path"), ClipboardCopy),
                ...(!remote && /Mac/.test(navigator.platform)
                  ? [item("preview", t("Open in Preview"), ImageIcon)]
                  : []),
              ],
            ]}
          />,
          document.body,
        )}
      {error && <WindowNotice role="alert" message={error} />}
    </>
  )
}
