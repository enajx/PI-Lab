import { createFileRoute } from "@tanstack/react-router"
import { ProjectMachineScope } from "../-ProjectActivity"
import { ScienceLibrary } from "./components/ScienceLibrary"

interface LibrarySearch {
  machineId?: string
  itemId?: string
  title?: string
}

/** Accept generated project attachment IDs only. The server verifies each link. */
export const Route = createFileRoute("/_shell/science/library")({
  validateSearch: ({ machineId, itemId, title }: Record<string, unknown>): LibrarySearch => ({
    machineId: typeof machineId === "string" && machineId ? machineId : undefined,
    itemId:
      typeof itemId === "string" && /^project:[^:]+:[a-z0-9]+:[a-z0-9]+$/i.test(itemId)
        ? itemId
        : undefined,
    title: typeof title === "string" ? title : undefined,
  }),
  component: LibraryRoute,
})

function LibraryRoute() {
  const { machineId, itemId, title } = Route.useSearch()
  return (
    <ProjectMachineScope machineId={machineId ?? null}>
      <ScienceLibrary
        key={machineId ?? "local"}
        initialFile={itemId ? { itemId, title: title || itemId } : undefined}
      />
    </ProjectMachineScope>
  )
}
