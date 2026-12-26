import { Button, cn } from "@pi-lab/ui"
import { useNavigate } from "@tanstack/react-router"
import { MonitorCloud, Plus, Wrench } from "lucide-react"
import { useRef, useState } from "react"
import { usePopupDismiss } from "../../../../components/usePopupDismiss"
import { useTranslate } from "../../../../i18n/language"
import { localServerOff } from "../../../../machines/localServer"
import { MachineConnectionRow, MachineRow } from "../../../../machines/MachineControls"
import { useDeviceMachineSettings, useMachines } from "../../../../machines/machines"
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
        <MonitorCloud className="size-4" aria-hidden />
      </button>
      {open ? <MachineStatusPanel close={() => setOpen(false)} /> : null}
    </div>
  )
}

/** Use the same connection states as the status bar and the same SSH setup as Settings. */
function MachineStatusPanel({ close }: { close: () => void }) {
  const t = useTranslate()
  const navigate = useNavigate()
  const [adding, setAdding] = useState(false)
  const machines = useMachines(false)
  const state = useConnectionState()
  return (
    <div
      role="dialog"
      aria-label={t("Machines")}
      data-testid="machine-status-panel"
      className={cn(
        "absolute top-10 right-0 z-50 max-h-[calc(100vh-5rem)] max-w-[calc(100vw-6rem)] overflow-y-auto rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-xl",
        adding ? "w-[32rem]" : "w-80",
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
      {adding ? (
        <AddMachineForm initialHost="" onAdded={() => setAdding(false)} />
      ) : (
        <Button type="button" size="sm" variant="outline" onClick={() => setAdding(true)}>
          <Plus className="size-4" aria-hidden />
          {t("Add machine")}
        </Button>
      )}
    </div>
  )
}
