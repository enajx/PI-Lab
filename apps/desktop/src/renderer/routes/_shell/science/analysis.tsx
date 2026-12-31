import { createFileRoute, redirect } from "@tanstack/react-router"
import { projectAgentAddress } from "../../../notifications/agentNavigation"
import { readShowAnalysisSection } from "../../../preferences/preferences"
import { ProjectMachineScope } from "../-ProjectActivity"
import { ScienceAnalysis } from "./components/ScienceAnalysis"
import {
  focusSessionFromSearch,
  validateSessionViewSearch,
} from "./components/ScienceSessionPanel/sessionViewSearch"

/**
 * Analysis science tab route — the read-only data browser.
 * Sibling routes (cluster / skills / library) live alongside; the nav registry
 * (`scienceNavItems`) lists the as-yet-unbuilt ones as "coming soon".
 *
 * `?projectId=` opens it on one project, `file` previews that file, and `experiment`
 * (with its `folder`) opens an experiment's folder in the list.
 * `machineId` shows a project of another machine through that machine's server.
 * An address that names an agent (`sessionId`, `agentId`, from an earlier version)
 * goes to the Project view, which shows the agent's tab.
 *
 * Guarded by the "Analysis" section preference (Settings → Sections): when the
 * section is hidden, both the sidebar row and this route disappear, so a direct
 * navigation redirects home rather than reaching a hidden surface.
 */
export const Route = createFileRoute("/_shell/science/analysis")({
  validateSearch: validateSessionViewSearch,
  beforeLoad: ({ search }) => {
    const focus = focusSessionFromSearch(search)
    if (search.projectId && focus) {
      throw redirect(
        projectAgentAddress(
          {
            machineId: search.machineId,
            projectId: search.projectId,
            workspaceId: null,
            sessionId: focus.sessionId,
            agentId: focus.agentId,
            label: focus.agentLabel,
          },
          `analysis-${focus.sessionId}`,
        ),
      )
    }
    if (!readShowAnalysisSection()) throw redirect({ to: "/" })
  },
  component: AnalysisRoute,
})

function AnalysisRoute() {
  const search = Route.useSearch()
  return (
    <ProjectMachineScope machineId={search.machineId ?? null}>
      <ScienceAnalysis
        key={search.machineId ?? "local"}
        initialProjectId={search.projectId}
        initialExperiment={search.experiment}
        initialFolder={search.folder}
        initialFile={search.file ?? null}
      />
    </ProjectMachineScope>
  )
}
