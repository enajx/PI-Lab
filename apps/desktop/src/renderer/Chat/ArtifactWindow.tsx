import { useQuery } from "@tanstack/react-query"
import { lazy, Suspense, useEffect, useState } from "react"
import {
  type ArtifactWindow as ArtifactWindowInput,
  artifactWindowSchema,
} from "../../shared/threadArtifacts"
import { useTranslate } from "../i18n/language"
import { MachineScope } from "../machines/machines"
import { WindowNotice } from "../notifications/WindowNotice"
import { ProjectActivityProvider, useAgentStatus } from "../routes/_shell/-ProjectActivity"
import { PreviewBody } from "../routes/_shell/science/components/ScienceAnalysis/components/AnalysisPreview/AnalysisPreview"
import { useTRPC } from "../trpc/react"
import { ThreadBody } from "./ThreadsPanel"

const PdfViewer = lazy(() =>
  import("../Editor/components/PdfViewer/PdfViewer").then(({ PdfViewer }) => ({
    default: PdfViewer,
  })),
)

/** The native artifact window has its own server connection and no project navigation. */
export function ArtifactWindow() {
  const t = useTranslate()
  const search = new URLSearchParams(window.location.hash.slice(1))
  const parsed = artifactWindowSchema.safeParse({
    projectId: search.get("projectId"),
    sessionId: search.get("sessionId"),
    childId: search.get("childId"),
    relPath: search.get("relPath"),
    showContext: search.get("showContext") === "true",
    machineId: search.get("machineId"),
  })
  if (!parsed.success)
    return (
      <WindowNotice
        role="alert"
        testId="artifact-unavailable"
        message={t("This artifact is unavailable.")}
        persistent
      />
    )
  return (
    <MachineScope machineId={parsed.data.machineId}>
      <ArtifactLayout input={parsed.data} />
    </MachineScope>
  )
}

function ArtifactLayout({ input }: { input: ArtifactWindowInput }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const [load, setLoad] = useState(false)
  const [dataset, setDataset] = useState<string | null>(null)
  const { projectId, sessionId, childId, relPath, showContext } = input
  const query = useQuery(
    trpc.sessions.threadArtifactPreview.queryOptions({
      projectId,
      sessionId,
      childId,
      relPath,
      load,
      dataset,
    }),
  )
  const pdf = query.data?.pdf
  const filename = relPath.split("/").at(-1) ?? relPath
  useEffect(() => {
    document.title = filename
  }, [filename])
  return (
    <main className="flex h-dvh flex-col bg-background text-foreground">
      <header className="app-drag flex h-12 shrink-0 items-center justify-center border-b border-border px-20">
        <h1 className="truncate font-medium text-sm" title={relPath}>
          {filename}
        </h1>
      </header>
      <div className="flex min-h-0 flex-1">
        <section
          aria-label={t("Artifact")}
          className={
            pdf
              ? "flex min-w-0 flex-1 flex-col overflow-hidden"
              : "min-w-0 flex-1 overflow-auto p-4"
          }
        >
          {query.isPending ? <p>{t("Loading preview…")}</p> : null}
          {query.error ? (
            <WindowNotice
              role="alert"
              testId="artifact-preview-error"
              persistent={!query.data}
              message={query.error.message}
            />
          ) : null}
          {pdf ? (
            <Suspense fallback={<p>{t("Loading PDF viewer…")}</p>}>
              <PdfViewer
                source={{
                  stat: async () => ({ exists: true, ...pdf.baseline }),
                  read: async () => pdf,
                  reverseSync: null,
                }}
                sourceKey={relPath}
                relPath={relPath}
                location={null}
                onSource={() => undefined}
                build={null}
                onMessage={() => undefined}
              />
            </Suspense>
          ) : null}
          {query.data?.preview ? (
            <PreviewBody
              preview={query.data.preview}
              kind={query.data.artifact.kind}
              projectId={projectId}
              projectPath={null}
              relPath={relPath}
              dataset={dataset}
              onLoad={() => setLoad(true)}
              onDataset={setDataset}
              readOnly
            />
          ) : null}
        </section>
        {showContext ? (
          <aside
            aria-label={t("Artifact thread")}
            className="flex w-[34%] min-w-48 flex-col overflow-auto border-l border-border"
          >
            <ProjectActivityProvider>
              <ArtifactThread input={input} />
            </ProjectActivityProvider>
          </aside>
        ) : null}
      </div>
    </main>
  )
}

function ArtifactThread({ input }: { input: ArtifactWindowInput }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const { projectId, sessionId, childId } = input
  const sessions = useAgentStatus()
  const agents = useQuery(trpc.agents.list.queryOptions())
  const session = sessions.data?.find(
    (item) => item.sessionId === sessionId && item.projectId === projectId,
  )
  const children = useQuery({
    ...trpc.sessions.subagents.queryOptions({ projectId }),
    enabled: childId !== null,
  })
  const child =
    children.data?.find((item) => item.id === childId && item.sessionId === sessionId) ?? null
  const error = sessions.error ?? children.error
  if (error) {
    return (
      <WindowNotice
        role="alert"
        testId="artifact-thread-error"
        persistent
        message={error.message}
      />
    )
  }
  if (!sessions.data || (childId && children.isPending)) {
    return <p className="p-3">{t("Loading thread…")}</p>
  }
  if (!session || (childId && !child)) {
    return <p className="p-3">{t("This thread is unavailable.")}</p>
  }
  const agentName =
    agents.data?.find((agent) => agent.id === session.agentId)?.label ?? session.agentId
  return (
    <>
      <h2 className="border-b border-border p-3 font-medium text-sm">
        {child?.name ?? `${agentName} · ${sessionId.slice(-6)}`}
      </h2>
      <ThreadBody projectId={projectId} session={session} child={child} />
    </>
  )
}
