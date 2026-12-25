import { useQueries, useQuery } from "@tanstack/react-query"
import { useId } from "react"
import { useTranslate } from "../../i18n/language"
import { MACHINES_QUERY_KEY, useMachineScope } from "../../machines/machines"
import { WindowNotice } from "../../notifications/WindowNotice"
import { desktopIpc } from "../../trpc/client"
import { useTRPC } from "../../trpc/react"

const INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md", "GEMINI.md"]

/** Show the machine and existing agent instruction files in the active workspace. */
export function ProjectEnvironmentSummary({ workspaceId }: { workspaceId: string }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const headingId = useId()
  const machine = useMachineScope()
  const machines = useQuery({
    queryKey: MACHINES_QUERY_KEY,
    queryFn: () => desktopIpc().desktop.machines.list.query(),
    enabled: machine !== null,
    retry: false,
  })
  const machineName = machines.data?.find((entry) => entry.machineId === machine?.machineId)?.name
  const instructions = useQueries({
    queries: INSTRUCTION_FILES.map((relPath) =>
      trpc.files.stat.queryOptions({ workspaceId, relPath }),
    ),
  })
  const found = INSTRUCTION_FILES.filter((_, index) => instructions[index]?.data?.exists)
  const failed = instructions.find((query) => query.isError)
  const pending = instructions.some((query) => query.isPending)

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-1.5 border-border border-t pt-3"
    >
      <h3 id={headingId} className="font-medium text-foreground text-sm">
        {t("Environment")}
      </h3>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
        <dt className="text-muted-foreground">{t("Machine")}</dt>
        <dd className="break-words">
          {machine ? (machineName ?? t("Remote machine")) : t("This Mac")}
        </dd>
        <dt className="text-muted-foreground">{t("Instruction files")}</dt>
        <dd className="break-words">
          {found.length > 0 && found.join(", ")}
          {failed ? (
            <WindowNotice
              role="alert"
              testId="project-instructions-error"
              message={`${t("Could not read instruction files")} (${failed.error?.message})`}
            />
          ) : pending ? (
            <p>{t("Loading…")}</p>
          ) : found.length === 0 ? (
            t("No instruction files")
          ) : null}
        </dd>
      </dl>
    </section>
  )
}
