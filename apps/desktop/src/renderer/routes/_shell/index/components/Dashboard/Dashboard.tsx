import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core"
import {
  arrayMove,
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import type { ProjectCardButton } from "@pi-lab/local-db/editor-settings"
import { cn } from "@pi-lab/ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { type ComponentProps, useCallback, useEffect, useRef, useState } from "react"
import { CardGrid, ResizableCardGridItem } from "../../../../../components/CardGrid"
import { useTranslate } from "../../../../../i18n/language"
import { localServerOff } from "../../../../../machines/localServer"
import {
  effectiveFilter,
  filterShows,
  MachineFilter,
} from "../../../../../machines/MachineControls"
import { showMachineUi, useMachines, useRemoteProjects } from "../../../../../machines/machines"
import { projectRoute } from "../../../../../machines/projectRoute"
import {
  hiddenProjectCount,
  RemoteProjectCards,
  shownProjects,
} from "../../../../../machines/RemoteProjects"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import {
  useMachineFilter,
  useShowHiddenProjects,
  useSidebarCollapsed,
} from "../../../../../preferences/preferences"
import { useTRPC } from "../../../../../trpc/react"
import { useProjectCardButtons } from "../../../../../trpc/useProjectCardButtons"
import { useAddProjectController } from "../../../components/AddProjectController"
import { AddProjectMenu } from "../../../components/AddProjectMenu"
import { ProjectVisibilityToggle } from "../../../components/ProjectVisibilityToggle"
import { useProjectReorder } from "../../../components/useProjectReorder"
import {
  TitleBarSystemControls,
  titleBarControlClass,
  titleBarHeaderClass,
} from "../../../titleBar"
import { ProjectCard } from "../ProjectCard"

type DashboardProject = ComponentProps<typeof ProjectCard>["project"]

/** A pointer must move this far before a press becomes a card drag, so a click still opens. */
const DRAG_ACTIVATION_DISTANCE_PX = 6

/** How long the other cards take to slide out of the way while one is dragged. */
const SLIDE_TRANSITION = { duration: 160, easing: "cubic-bezier(0.2, 0, 0, 1)" }

/**
 * One project card that can be dragged (by its thumbnail or body) or moved with the
 * keyboard (focus it, Space, arrow keys, Space) to a new place in the grid.
 */
function SortableProjectCard({
  project,
  shownButtons,
}: {
  project: DashboardProject
  shownButtons: ReadonlySet<ProjectCardButton>
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: project.id, transition: SLIDE_TRANSITION })
  return (
    <ResizableCardGridItem
      ref={(element) => {
        setNodeRef(element)
        setActivatorNodeRef(element)
      }}
      cardId={project.id}
      label={project.name}
      testId="project-card-grid-item"
      {...attributes}
      {...listeners}
      data-dragging={isDragging}
      className={cn(
        "rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring",
        isDragging && "z-30 cursor-grabbing shadow-xl",
      )}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      <ProjectCard project={project} machine={null} shownButtons={shownButtons} />
    </ResizableCardGridItem>
  )
}

/**
 * The project-cards dashboard is the shell home. A responsive grid of large project cards, one per
 * opened project in the saved project order (shared with the sidebar), with a
 * bottom-corner handle that sets one shared card width and height. Cards are moved by
 * dragging them (dnd-kit sortable grid); the New project card stays last and fixed.
 *
 * This is the functional first pass: the structure (grid, card, gradient/
 * thumbnail/drag-drop, direct resizing) is here; the heavy visual polish and the
 * richer per-card contents are intentionally deferred.
 */
export function Dashboard() {
  const t = useTranslate()
  // Read here, on this Mac's server, for local and remote cards alike.
  const [shownButtons] = useProjectCardButtons()
  const trpc = useTRPC()
  const navigate = useNavigate()
  const { openAddProject } = useAddProjectController()
  const trayRequestHandled = useRef(false)
  const queryClient = useQueryClient()
  // "Local server: Off": no local projects (none are asked for).
  const localOff = localServerOff()
  const projectsQuery = useQuery({ ...trpc.projects.list.queryOptions(), enabled: !localOff })
  const localProjects = localOff ? [] : projectsQuery.data
  const [collapsed] = useSidebarCollapsed()
  // Remote machines: their projects follow this Mac's, each with a machine label.
  const machineList = useMachines(false)
  const machines = machineList ?? []
  const remote = useRemoteProjects(machines)
  const [machineFilterValue, setMachineFilter] = useMachineFilter()
  const machineFilter = effectiveFilter(machineFilterValue, machines)
  const showLocal = filterShows(machineFilter, null)

  const projects = localProjects ?? []
  // The machines the filter shows. Their hidden projects and this Mac's (when shown) count for Show hidden.
  const shownRemote = remote.filter((entry) => filterShows(machineFilter, entry.machine.machineId))
  const hiddenCount = hiddenProjectCount(
    showLocal ? localProjects : [],
    machineList === null ? null : shownRemote,
  )
  const [showHidden, setShowHidden] = useShowHiddenProjects(hiddenCount)
  const visibleProjects = showLocal ? shownProjects(projects, showHidden) : []
  const [reorderError, setReorderError] = useState<string | null>(null)
  const reorderProjects = useProjectReorder(setReorderError)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: DRAG_ACTIVATION_DISTANCE_PX } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const visibleIds = visibleProjects.map((project) => project.id)
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    setReorderError(null)
    reorderProjects(
      arrayMove(
        visibleIds,
        visibleIds.indexOf(String(active.id)),
        visibleIds.indexOf(String(over.id)),
      ),
    )
  }
  const invalidateProjects = useCallback(
    () => queryClient.invalidateQueries({ queryKey: trpc.projects.list.queryKey() }),
    [queryClient, trpc],
  )

  useEffect(() => {
    if (trayRequestHandled.current) return
    const search = window.location.hash.split("?", 2)[1]
    if (!search || !new URLSearchParams(search).has("newProject")) return
    trayRequestHandled.current = true
    openAddProject({
      onAdded: (project, machineId) => {
        if (machineId === null) void invalidateProjects()
        void navigate(projectRoute(machineId, project.id))
      },
    })
    const cleanHash = window.location.hash.split("?", 1)[0]
    window.history.replaceState(null, "", `${window.location.href.split("#", 1)[0]}${cleanHash}`)
  }, [openAddProject, navigate, invalidateProjects])

  return (
    <div data-testid="dashboard" className="flex h-full flex-col">
      <header
        className={cn(
          "flex shrink-0 items-center justify-between gap-4 border-border border-b py-3",
          titleBarHeaderClass(collapsed),
        )}
      >
        <h1 className="text-foreground text-sm tracking-tight">{t("Projects Dashboard")}</h1>
        <div className={cn("flex shrink-0 items-center gap-3", titleBarControlClass(collapsed))}>
          {showMachineUi(machines) ? (
            <MachineFilter
              machines={machines}
              value={machineFilter}
              onChange={setMachineFilter}
              testId="dashboard-machine-filter"
              className=""
            />
          ) : null}
          <ProjectVisibilityToggle
            hiddenCount={hiddenCount ?? 0}
            showHidden={showHidden}
            collapsed={false}
            testId="dashboard-show-hidden-projects"
            onToggle={() => setShowHidden(!showHidden)}
          />
          <TitleBarSystemControls />
        </div>
      </header>

      <div className="ux-dashboard min-h-0 flex-1 overflow-y-auto px-6 pt-12 pb-6">
        {/* With no projects the New project card alone is shown, with no text above it. */}
        {showLocal && projects.length > 0 && visibleProjects.length === 0 ? (
          <p
            data-testid="dashboard-empty"
            className="text-muted-foreground text-sm leading-relaxed"
          >
            {t("All projects are hidden. Use Show hidden to restore one.")}
          </p>
        ) : null}
        {reorderError ? (
          <WindowNotice
            role="alert"
            testId="dashboard-reorder-error"
            message={reorderError}
            onDismiss={() => setReorderError(null)}
          />
        ) : null}
        <CardGrid
          surface="dashboard"
          cardIds={
            localProjects === undefined ? null : visibleProjects.map((project) => project.id)
          }
          testId="dashboard-grid"
          className="gap-6"
        >
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={visibleIds} strategy={rectSortingStrategy}>
              {visibleProjects.map((project) => (
                <SortableProjectCard
                  key={project.id}
                  project={project}
                  shownButtons={shownButtons}
                />
              ))}
            </SortableContext>
          </DndContext>
          {shownRemote.map((entry) => (
            <RemoteProjectCards
              key={entry.machine.machineId}
              machine={entry.machine}
              projects={entry.projects}
              showHidden={showHidden}
              shownButtons={shownButtons}
            />
          ))}
          <AddProjectMenu
            variant="dashboard-card"
            onAdded={(_project, machineId) => {
              if (machineId === null) void invalidateProjects()
            }}
          />
        </CardGrid>
      </div>
    </div>
  )
}
