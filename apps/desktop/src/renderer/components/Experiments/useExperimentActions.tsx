import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import {
  Archive,
  ArchiveRestore,
  ChartArea,
  Copy,
  FlaskConical,
  FolderOpen,
  LayoutDashboard,
  MessageSquare,
} from "lucide-react"
import { lazy, type ReactNode, Suspense, useState } from "react"
import { useTranslate } from "../../i18n/language"
import { useMachineScope } from "../../machines/machines"
import { WindowNotice } from "../../notifications/WindowNotice"
import { useShowAnalysisSection } from "../../preferences/preferences"
import { PaperMenu, type PaperMenuPlace } from "../../routes/_shell/components/PaperMenu"
import { useProjectChat } from "../../routes/_shell/components/useProjectChat"
import { useTRPC, useTRPCClient } from "../../trpc/react"
import type { RouterOutputs } from "../../trpc/types"
import type { Flag, Row } from "./experimentTable"

const TrackingDialog = lazy(() =>
  import("./TrackingDialog").then((m) => ({ default: m.TrackingDialog })),
)

/** What the actions need to know about one experiment. */
export type ExperimentTarget = Pick<
  Row,
  "projectId" | "id" | "title" | "machine" | "command" | "folder" | "archived"
>

/** The recorded facts an agent needs to find the experiment. */
function facts({ id, title, machine, command, folder }: ExperimentTarget): string {
  return [
    `Experiment: ${id}`,
    ...(title && title !== id ? [`Description: ${title}`] : []),
    ...(machine ? [`Machine: ${machine}`] : []),
    ...(command ? [`Command: ${command}`] : []),
    ...(folder ? [`Results: ${folder}`] : []),
  ].join("\n")
}

function askPrompt(target: ExperimentTarget): string {
  return [
    `I want to talk about the experiment ${target.id} of this project.`,
    facts(target),
    "Read its entry in the experiments file and its results first. Start with a short summary. Then wait for my questions.",
  ].join("\n\n")
}

/**
 * The actions on an experiment and its right-click menu, for the table and the project's list.
 * `onLeave` runs when an action moves to another view. Draw `element` once.
 */
export function useExperimentActions({
  onOpen,
  onLeave,
}: {
  onOpen: (target: ExperimentTarget) => void
  onLeave: () => void
}): {
  setArchived: (target: ExperimentTarget) => void
  setFlag: (target: ExperimentTarget, flag: Flag | null) => void
  /** Show a report in Analysis. Null when the Analysis section is turned off. */
  openReport: ((target: ExperimentTarget, file: string) => void) | null
  openMenu: (target: ExperimentTarget, place: PaperMenuPlace) => void
  pending: boolean
  element: ReactNode
} {
  const t = useTranslate()
  const navigate = useNavigate()
  const trpc = useTRPC()
  const client = useTRPCClient()
  const queryClient = useQueryClient()
  const machineId = useMachineScope()?.machineId
  const [analysis] = useShowAnalysisSection()
  const [menu, setMenu] = useState<{ target: ExperimentTarget; place: PaperMenuPlace } | null>(null)
  const [reports, setReports] = useState<ExperimentTarget | null>(null)
  const chat = useProjectChat({ name: "experiment-chat", onOpened: onLeave })
  const archive = useMutation(
    trpc.science.experiments.setExperimentArchived.mutationOptions({
      onSuccess: () =>
        Promise.all([
          queryClient.invalidateQueries({
            queryKey: trpc.science.experiments.overview.queryKey(),
          }),
          queryClient.invalidateQueries({ queryKey: trpc.science.experiments.panel.queryKey() }),
        ]),
    }),
  )
  const overviewKey = trpc.science.experiments.overview.queryKey()
  const flagging = useMutation(
    trpc.science.experiments.setExperimentFlag.mutationOptions({
      // Reading every project again takes a while, so only the changed row is updated.
      onSuccess: async (_result, { projectId, id, flag }) => {
        // An answer that is still loading can hold the old flag.
        await queryClient.cancelQueries({ queryKey: overviewKey })
        queryClient.setQueriesData<RouterOutputs["science"]["experiments"]["overview"]>(
          { queryKey: overviewKey },
          (data) =>
            data && {
              ...data,
              rows: data.rows.map((row) =>
                row.projectId === projectId && row.id === id ? { ...row, flag } : row,
              ),
            },
        )
      },
    }),
  )
  const reveal = useMutation({
    mutationFn: async ({ projectId, folder }: { projectId: string; folder: string }) => {
      const workspace = await client.workspaces.ensureMain.mutate({ projectId })
      await client.files.reveal.mutate({ workspaceId: workspace.id, relPath: folder })
    },
  })
  const setArchived = ({ projectId, id, archived }: ExperimentTarget) =>
    archive.mutate({ projectId, id, archived: !archived })
  const openAnalysis = ({ projectId, id }: ExperimentTarget, search: { file?: string }) => {
    void navigate({
      to: "/science/analysis",
      search: { projectId, experiment: id, ...search, ...(machineId ? { machineId } : {}) },
    })
    onLeave()
  }
  const failed = [archive, flagging, reveal].find((action) => action.isError)

  /** Every action, in the order of the menu. */
  function items(target: ExperimentTarget) {
    const { projectId, id, folder, archived } = target
    return [
      { label: t("Open"), icon: FlaskConical, disabled: false, run: () => onOpen(target) },
      {
        label: t("Reports"),
        icon: LayoutDashboard,
        disabled: false,
        run: () => setReports(target),
      },
      {
        label: t("Ask agent"),
        icon: MessageSquare,
        disabled: chat.pending,
        run: () => chat.start({ projectId, label: id, prompt: askPrompt(target) }),
      },
      ...(analysis
        ? [
            {
              label: t("Open in Analysis"),
              icon: ChartArea,
              disabled: folder === null,
              run: () => openAnalysis(target, {}),
            },
          ]
        : []),
      // Finder shows only the files of this computer.
      ...(machineId
        ? []
        : [
            {
              label: t("Reveal in Finder"),
              icon: FolderOpen,
              disabled: folder === null,
              run: () => {
                if (folder !== null) reveal.mutate({ projectId, folder })
              },
            },
          ]),
      {
        label: t("Copy name"),
        icon: Copy,
        disabled: false,
        run: () => void navigator.clipboard.writeText(id),
      },
      {
        label: archived ? t("Restore") : t("Archive"),
        icon: archived ? ArchiveRestore : Archive,
        disabled: archive.isPending,
        run: () => setArchived(target),
      },
    ]
  }

  return {
    setArchived,
    setFlag: ({ projectId, id }, flag) => flagging.mutate({ projectId, id, flag }),
    openReport: analysis ? (target, file) => openAnalysis(target, { file }) : null,
    openMenu: (target, place) => setMenu({ target, place }),
    pending: chat.pending || archive.isPending,
    element: (
      <>
        {menu && (
          <PaperMenu
            label={menu.target.id}
            place={menu.place}
            onClose={() => setMenu(null)}
            items={items(menu.target)}
          />
        )}
        {reports && (
          <Suspense fallback={null}>
            <TrackingDialog
              projectId={reports.projectId}
              id={reports.id}
              section="reports"
              onClose={() => setReports(null)}
            />
          </Suspense>
        )}
        {chat.notice}
        {failed?.error && (
          <WindowNotice
            key={failed.submittedAt}
            role="alert"
            testId="experiment-action-error"
            message={failed.error.message}
          />
        )}
      </>
    ),
  }
}
