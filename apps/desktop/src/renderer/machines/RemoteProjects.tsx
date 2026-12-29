import type { ProjectCardButton } from "@pi-lab/local-db/editor-settings"
import { cn } from "@pi-lab/ui"
import { Link } from "@tanstack/react-router"
import { ResizableCardGridItem } from "../components/CardGrid"
import { useProjectHover } from "../components/ProjectHoverSummary"
import { ProjectNavigationBadge } from "../components/ProjectNavigationBadge"
import { useTranslate } from "../i18n/language"
import { ProjectActivityProvider } from "../routes/_shell/-ProjectActivity"
import { ProjectCard } from "../routes/_shell/index/components/ProjectCard"
import type { ProjectListItem } from "../trpc/types"
import { MachineLabel } from "./MachineControls"
import {
  type MachineProjects,
  MachineScope,
  type MachineSummary,
  useMachineState,
} from "./machines"
import { projectRoute } from "./projectRoute"

/**
 * Projects of remote machines in the Projects Dashboard and the sidebar. They
 * open in the machine's project view. While the machine is disconnected they
 * show greyed with the last list the machine gave.
 */

/**
 * One machine's projects as Dashboard cards (after this Mac's own cards): the
 * same card as a local project, inside the machine's {@link MachineScope}, so
 * its cover, agents line, buttons and milestone dots read and change the
 * project on that machine's server. Not draggable (the saved order is this
 * Mac's). Hidden projects show only with `showHidden` (the Show hidden toggle).
 */
export function RemoteProjectCards({
  machine,
  projects,
  showHidden,
  shownButtons,
}: {
  machine: MachineSummary
  projects: ProjectListItem[]
  showHidden: boolean
  shownButtons: ReadonlySet<ProjectCardButton>
}) {
  const state = useMachineState(machine.machineId)
  const offline = state === "disconnected"
  const { machineId } = machine
  const cardMachine = { machineId, name: machine.name, offline }
  return (
    <MachineScope machineId={machineId}>
      <ProjectActivityProvider>
        {shownProjects(projects, showHidden).map((project) => (
          <ResizableCardGridItem
            key={`${machineId}/${project.id}`}
            cardId={`${machineId}/${project.id}`}
            label={project.name}
            testId="remote-project-card"
            data-project-id={project.id}
            data-machine-id={machineId}
            data-offline={offline}
            className={cn("rounded-xl", offline && "opacity-50 grayscale")}
          >
            <ProjectCard project={project} machine={cardMachine} shownButtons={shownButtons} />
          </ResizableCardGridItem>
        ))}
      </ProjectActivityProvider>
    </MachineScope>
  )
}

/**
 * One machine's projects as sidebar rows (after this Mac's own rows). Hidden
 * projects show only with `showHidden`, faded like this Mac's hidden rows.
 */
export function RemoteProjectRows({
  machine,
  projects,
  collapsed,
  activeProjectId,
  showHidden,
}: {
  machine: MachineSummary
  projects: ProjectListItem[]
  collapsed: boolean
  activeProjectId: string | null
  showHidden: boolean
}) {
  const state = useMachineState(machine.machineId)
  return (
    <MachineScope machineId={machine.machineId}>
      {shownProjects(projects, showHidden).map((project) => (
        <RemoteProjectRow
          key={project.id}
          machine={machine}
          project={project}
          collapsed={collapsed}
          active={activeProjectId === project.id}
          offline={state === "disconnected"}
        />
      ))}
    </MachineScope>
  )
}

/** One remote navigation row, with hover data from its machine. */
function RemoteProjectRow({
  machine,
  project,
  collapsed,
  active,
  offline,
}: {
  machine: MachineSummary
  project: ProjectListItem
  collapsed: boolean
  active: boolean
  offline: boolean
}) {
  const t = useTranslate()
  const hover = useProjectHover({
    projectId: project.id,
    projectName: project.name,
    projectPath: project.repoPath,
    offline,
  })
  return (
    <>
      <Link
        {...projectRoute(machine.machineId, project.id)}
        {...hover.pointer}
        {...hover.focus}
        data-testid="remote-project-item"
        data-project-id={project.id}
        data-machine-id={machine.machineId}
        data-offline={offline}
        data-active={active}
        data-hidden={Boolean(project.archivedAt)}
        title={
          hover.enabled
            ? undefined
            : offline
              ? `${machine.name}: ${t("Disconnected")}`
              : project.repoPath
        }
        className={cn(
          "ux-project-row flex min-w-0 items-center gap-1.5 rounded-md px-2 text-sm transition-colors hover:bg-accent hover:text-accent-foreground",
          collapsed && "justify-center px-0",
          active && "bg-accent text-accent-foreground",
          project.archivedAt && "opacity-60",
          offline && "opacity-50 grayscale",
        )}
      >
        <ProjectNavigationBadge
          name={project.name}
          badge={project.metadata?.navigationBadge}
          thumbnail={null}
          className="bg-accent"
        />
        {collapsed ? (
          <span className="sr-only">{project.name}</span>
        ) : (
          <>
            <span className="min-w-0 flex-1 truncate">{project.name}</span>
            <MachineLabel name={machine.name} offline={offline} />
          </>
        )}
      </Link>
      {hover.tooltip}
    </>
  )
}

/** The projects that show: all with Show hidden, else only the ones not hidden. */
export function shownProjects(projects: ProjectListItem[], showHidden: boolean): ProjectListItem[] {
  return projects.filter((project) => showHidden || !project.archivedAt)
}

/**
 * How many projects are hidden, for the Show hidden toggle: this Mac's (`local`)
 * and the given machines' (`remote`, null while the machine list is not read).
 * Null (unknown) until every list is known, so a list that is still loading
 * does not count as "no hidden projects" and turn Show hidden off.
 */
export function hiddenProjectCount(
  local: ProjectListItem[] | undefined,
  remote: MachineProjects[] | null,
): number | null {
  if (local === undefined || remote === null || remote.some((entry) => !entry.known)) return null
  return [local, ...remote.map((entry) => entry.projects)].reduce(
    (count, projects) => count + projects.filter((project) => Boolean(project.archivedAt)).length,
    0,
  )
}
