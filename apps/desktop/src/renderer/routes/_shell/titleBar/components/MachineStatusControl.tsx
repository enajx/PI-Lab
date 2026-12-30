import { Button, cn } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { Plus, Server, Wrench } from "lucide-react"
import { useRef, useState } from "react"
import { usePopupDismiss } from "../../../../components/usePopupDismiss"
import { useTranslate } from "../../../../i18n/language"
import { localServerOff } from "../../../../machines/localServer"
import { MachineConnectionRow, MachineRow } from "../../../../machines/MachineControls"
import {
  hostsWithoutServer,
  type MachineSummary,
  useDeviceMachineSettings,
  useMachines,
} from "../../../../machines/machines"
import { WindowNotice } from "../../../../notifications/WindowNotice"
import { desktopIpc } from "../../../../trpc/client"
import { useConnectionState } from "../../../../trpc/connectionStatus"
import { rememberCurrentSettingsReturnRoute } from "../../-settingsReturnRoute"
import { AddMachineForm } from "../../settings/components/MachinesSection"

/** Show device connections and add a machine without leaving the current view. */
export function MachineStatusControl() {
  const t = useTranslate()
  const settings = useDeviceMachineSettings()
  const [open, setOpen] = useState(false)
  const hostRef = useRef<HTMLDivElement | null>(null)
  usePopupDismiss(open, [hostRef], () => setOpen(false))
  if (!settings?.multiMachine) return null

  const label = t("Machines")
  return (
    <div ref={hostRef} className="app-no-drag relative shrink-0">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        data-testid="machine-status-control"
        title={label}
        data-feature-label={label}
        data-feature-help={t("Other computers whose PI Lab server this app connects to over SSH.")}
        onClick={() => setOpen((current) => !current)}
        className="app-no-drag relative inline-flex h-7 w-7 items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-muted hover:text-hover-foreground"
      >
        <Server className="size-4" aria-hidden />
      </button>
      {open ? (
        <MachineStatusPanel
          testId="machine-status-panel"
          className="absolute top-10 right-0"
          canAdd
          listHosts={false}
          close={() => setOpen(false)}
        />
      ) : null}
    </div>
  )
}

/** The machines with a PI Lab server, with the same SSH setup as Settings. The title bar and the footer open it. */
export function MachineStatusPanel({
  testId,
  className,
  canAdd,
  listHosts,
  close,
}: {
  testId: string
  /** Where it opens. */
  className: string
  /** Support remote machines is on. */
  canAdd: boolean
  /** Also list the SSH config's hosts without a server, to install it there. */
  listHosts: boolean
  close: () => void
}) {
  const t = useTranslate()
  const navigate = useNavigate()
  /** The SSH host the open Add machine form starts with; null while the form is closed. */
  const [adding, setAdding] = useState<string | null>(null)
  const machines = useMachines(false)
  const state = useConnectionState()
  return (
    <div
      role="dialog"
      aria-label={t("Machines")}
      data-testid={testId}
      className={cn(
        "z-50 max-h-[calc(100vh-5rem)] max-w-[calc(100vw-6rem)] overflow-y-auto rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-xl",
        adding === null ? "w-80" : "w-[32rem]",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold text-sm">{t("Machines")}</h2>
        <button
          type="button"
          aria-label={t("Settings")}
          title={t("Settings")}
          onClick={() => {
            rememberCurrentSettingsReturnRoute()
            close()
            void navigate({ to: "/settings", search: { section: "machines" } })
          }}
          className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-hover-foreground"
        >
          <Wrench className="size-4" aria-hidden />
        </button>
      </div>
      <ul className="mt-2 mb-3 space-y-1.5">
        {localServerOff() ? null : (
          <MachineConnectionRow machine={null} state={state} testId="machine-status-local" />
        )}
        {machines?.map((machine) => (
          <MachineRow key={machine.machineId} machine={machine} testId="machine-status-remote" />
        ))}
      </ul>
      {!canAdd ? null : adding === null ? (
        <>
          {listHosts ? <OtherHosts machines={machines ?? []} onPick={setAdding} /> : null}
          <Button type="button" size="sm" variant="outline" onClick={() => setAdding("")}>
            <Plus className="size-4" aria-hidden />
            {t("Add machine")}
          </Button>
        </>
      ) : (
        <AddMachineForm initialHost={adding} onAdded={() => setAdding(null)} />
      )}
    </div>
  )
}

/** The SSH config's hosts without a PI Lab server. A click opens Add machine for that host. */
function OtherHosts({
  machines,
  onPick,
}: {
  machines: MachineSummary[]
  onPick: (host: string) => void
}) {
  const t = useTranslate()
  const hosts = useQuery({
    queryKey: ["desktop", "machines", "sshHosts"],
    queryFn: () => desktopIpc().desktop.machines.sshHosts.query(),
  })
  if (hosts.error)
    return (
      <WindowNotice
        role="alert"
        testId="status-ssh-error"
        message={`${t("Could not read ~/.ssh/config")}: ${hosts.error.message}`}
      />
    )
  const others = hostsWithoutServer(hosts.data ?? [], machines)
  if (others.length === 0) return null
  return (
    <>
      <h2 className="font-semibold text-sm">{t("Other Hosts")}</h2>
      <ul className="-mx-1 mt-1 mb-3 max-h-60 overflow-y-auto">
        {others.map((host) => (
          <li key={host}>
            <button
              type="button"
              aria-label={`${host}: ${t("Install the PI Lab server")}`}
              title={t("Install the PI Lab server")}
              data-testid="status-bar-host"
              onClick={() => onPick(host)}
              className="flex w-full items-baseline justify-between gap-2 rounded px-1 py-1 text-xs hover:bg-muted"
            >
              <span className="truncate font-medium">{host}</span>
              <span className="shrink-0 text-muted-foreground">{t("Install")}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}
