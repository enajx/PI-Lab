import { cn } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { useTranslate } from "../../../../i18n/language"
import { DeviceQueries, useMachineScope, useMachines } from "../../../../machines/machines"
import { displayPath } from "../../../../trpc/displayPath"
import { useTRPC } from "../../../../trpc/react"

/** "lab-mini.local" as "lab-mini". An address stays whole. */
function shortHostName(hostname: string): string {
  return /^[\d.]+$/.test(hostname) ? hostname : (hostname.split(".")[0] ?? hostname)
}

/**
 * Where the open project lives, after its name in the header: the machine and
 * the path, with `~` for that machine's home folder. Both come from the server
 * of the surrounding machine scope, and nothing shows until it answers. When the
 * header is narrow the path shortens and then goes, and after it the machine: a
 * part that no longer fits wraps to a second line, which the header cuts off.
 */
export function ProjectPlace({ path }: { path: string }) {
  const trpc = useTRPC()
  const machine = useMachineScope()
  const hello = useQuery(trpc.server.hello.queryOptions())
  if (!hello.data) return null
  const { hostname, homeDir } = hello.data
  const shownPath = displayPath(path, homeDir)
  return (
    <div className="flex h-5 min-w-0 max-w-max shrink-0 grow basis-20 flex-wrap content-start overflow-hidden text-engraved text-xs leading-5">
      {machine ? (
        <DeviceQueries>
          <RemoteMachineName machineId={machine.machineId} />
        </DeviceQueries>
      ) : hostname ? (
        <MachineName name={shortHostName(hostname)} />
      ) : null}
      <Part className="max-w-max grow basis-20">
        <span
          data-testid="project-view-path"
          dir="ltr"
          title={path}
          className="app-no-drag cursor-text select-text truncate"
        >
          {shownPath}
        </span>
      </Part>
    </div>
  )
}

/** The machine's name as the app shows it elsewhere. */
function RemoteMachineName({ machineId }: { machineId: string }) {
  const machine = useMachines(false)?.find((item) => item.machineId === machineId)
  return machine ? <MachineName name={machine.name} /> : null
}

function MachineName({ name }: { name: string }) {
  const t = useTranslate()
  return (
    <Part className="max-w-full">
      <span data-testid="project-view-machine" className="truncate">
        {t("machine:{name}").replace("{name}", name)}
      </span>
    </Part>
  )
}

/** One part of the header line, with the divider before it. */
function Part({ className, children }: { className: string; children: ReactNode }) {
  return (
    <div className={cn("flex min-w-0 items-center", className)}>
      <span
        aria-hidden="true"
        data-testid="project-view-divider"
        className="mx-2 h-3 w-px shrink-0 bg-engraved"
      />
      {children}
    </div>
  )
}
