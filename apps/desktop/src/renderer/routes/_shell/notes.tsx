import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { MachineScope, showMachineUi, useMachines } from "../../machines/machines"
import { NotesView } from "../../Notes/NotesView"
import { useDisplayPath } from "../../trpc/displayPath"
import { useTRPCClient } from "../../trpc/react"

/** Search params of the Notes route. */
export interface NotesSearch {
  /** The machine whose files Notes shows; absent for this Mac. */
  machineId?: string
  /** One-time action from the palette or the New note shortcut; cleared once done. */
  action?: "new" | "open-vault"
}

/** Notes mode: Markdown notes outside projects, in a notes folder ("vault") or a project. */
export const Route = createFileRoute("/_shell/notes")({
  validateSearch: (search: Record<string, unknown>): NotesSearch => ({
    machineId:
      typeof search.machineId === "string" && search.machineId ? search.machineId : undefined,
    action: search.action === "new" || search.action === "open-vault" ? search.action : undefined,
  }),
  component: NotesRoute,
})

function NotesRoute() {
  const { machineId, action } = Route.useSearch()
  const navigate = useNavigate()
  // Outside the machine scope: the folder picker and the home folder are this Mac's.
  const localClient = useTRPCClient()
  const localDisplay = useDisplayPath()
  const machines = useMachines(false) ?? []
  const remote = machineId !== undefined
  const machineChoice = showMachineUi(machines) ? (
    <select
      data-testid="notes-machine"
      aria-label="Machine"
      value={machineId ?? ""}
      onChange={(event) =>
        void navigate({
          to: "/notes",
          search: event.target.value ? { machineId: event.target.value } : {},
        })
      }
      className="h-7 rounded-md border border-border bg-background px-2 text-xs outline-none focus:border-ring"
    >
      <option value="">This Mac</option>
      {machines.map((machine) => (
        <option key={machine.machineId} value={machine.machineId}>
          {machine.name}
        </option>
      ))}
    </select>
  ) : null
  return (
    <MachineScope machineId={machineId ?? null}>
      <NotesView
        key={machineId ?? "local"}
        machineKey={machineId ?? "local"}
        machineId={machineId ?? null}
        action={action ?? null}
        onActionDone={() =>
          void navigate({ to: "/notes", search: machineId ? { machineId } : {}, replace: true })
        }
        pickFolder={remote ? null : () => localClient.system.pickDirectory.mutate()}
        displayPath={remote ? (path) => path : localDisplay}
        machineChoice={machineChoice}
      />
    </MachineScope>
  )
}
