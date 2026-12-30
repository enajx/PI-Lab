import { Button } from "@pi-lab/ui"
import { useMutation, useQuery } from "@tanstack/react-query"
import { type ReactNode, useEffect, useSyncExternalStore } from "react"
import { useTranslate } from "../../../../../i18n/language"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../../trpc/react"
import {
  readProjectPinnedPanels,
  readProjectWorkspaceState,
  subscribeProjectWorkspaceState,
  writeProjectPinnedPanels,
} from "../../../projects/-workspaceState"
import {
  RightSidebar,
  type RightSidebarLeadingTab,
  type RightSidebarTabVisibility,
} from "../../../projects/components/RightSidebar"

/**
 * The project's documents in a science view's right panel: the project view's right
 * sidebar (Research, TODOs, Files, Diary and the pinned Markdown panels, with the same
 * pin button), in the project's main folder. The pinned panels are the project's own
 * list, shared with the project view. `onCollapse` is the sidebar's collapse button,
 * or null for none (the panel has its collapse button elsewhere). Files the Files tab
 * opens go to `onOpenFile`, and an agent or terminal asked for in its + menu to
 * `onNewPane`. `leadingTabs` are tabs shown first (the Sessions tab of
 * Analysis and Tasks, and the open task in Tasks). `tabVisibility` is the view's choice of shown tabs
 * (Analysis and Tasks), or null to show them all. The parent keys it by project.
 */
export function ProjectDocumentsCard({
  projectId,
  activeId,
  onActiveIdChange,
  onCollapse,
  onOpenFile,
  onNewPane,
  leadingTabs,
  tabVisibility,
  settingsMenu,
  showSummary,
  showExperiments,
  hidden,
}: {
  projectId: string
  activeId: string
  onActiveIdChange: (id: string) => void
  onCollapse: (() => void) | null
  onOpenFile: (relPath: string) => void
  onNewPane: (kind: "agent" | "terminal") => void
  leadingTabs: RightSidebarLeadingTab[]
  tabVisibility: RightSidebarTabVisibility | null
  /** Optional controls beside the pin button. */
  settingsMenu: ReactNode | null
  /** Whether the view offers the Project Summary tab. */
  showSummary?: boolean
  showExperiments?: boolean
  hidden?: boolean
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const capabilities = useQuery(trpc.projects.capabilities.queryOptions({ id: projectId }))
  const ensureMain = useMutation(trpc.workspaces.ensureMain.mutationOptions())
  const { mutate: loadWorkspace } = ensureMain
  useEffect(() => loadWorkspace({ projectId }), [loadWorkspace, projectId])
  const workspaceId = ensureMain.data?.id

  const pinnedPanels =
    useSyncExternalStore(
      subscribeProjectWorkspaceState,
      () => readProjectWorkspaceState(projectId, true)?.pinnedPanels,
    ) ?? []
  function setPinnedPanels(update: (paths: string[]) => string[]) {
    writeProjectPinnedPanels(projectId, update(readProjectPinnedPanels(projectId)))
  }

  if (hidden && ensureMain.error) return null
  if (!workspaceId) {
    return (
      <div
        data-testid="project-documents-loading"
        className="ux-panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-panel-border"
      >
        {ensureMain.error ? (
          <WindowNotice
            role="alert"
            testId="science-documents-error"
            persistent
            action={
              <Button size="sm" onClick={() => loadWorkspace({ projectId })}>
                {t("Retry")}
              </Button>
            }
            message={ensureMain.error.message}
          />
        ) : (
          <p className="p-3 text-muted-foreground text-xs">{t("Loading…")}</p>
        )}
      </div>
    )
  }
  return (
    <>
      {!hidden && capabilities.error && (
        <WindowNotice
          role="alert"
          testId="science-capabilities-error"
          message={capabilities.error.message}
        />
      )}
      <RightSidebar
        projectId={projectId}
        showSummary={showSummary}
        showExperiments={showExperiments && !hidden}
        workspaceId={workspaceId}
        onOpenFile={onOpenFile}
        activeId={activeId}
        onActiveIdChange={onActiveIdChange}
        onCollapse={onCollapse}
        pinnedPanels={pinnedPanels}
        onPinFile={(relPath) =>
          setPinnedPanels((prev) => (prev.includes(relPath) ? prev : [...prev, relPath]))
        }
        onUnpinFile={(relPath) =>
          setPinnedPanels((prev) => prev.filter((path) => path !== relPath))
        }
        onNewPane={onNewPane}
        gitAvailable={capabilities.data?.git === true}
        filesPanelOpen={false}
        leadingTabs={leadingTabs}
        tabVisibility={tabVisibility}
        settingsMenu={settingsMenu ?? undefined}
      />
    </>
  )
}
