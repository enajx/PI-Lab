import type { ProjectDetails, ProjectMetadata } from "@pi-lab/local-db"
import type { ProjectCardButton } from "@pi-lab/local-db/editor-settings"
import { cn } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import {
  CalendarClock,
  ChartArea,
  Eye,
  EyeOff,
  FlaskConical,
  ImagePlus,
  LayoutGrid,
  ListTodo,
  Pencil,
  ScrollText,
  Sparkles,
  Telescope,
} from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import type { ArtefactTile } from "../../../../../../main/trpc/projects/artefactThumbnail"
import { useCardGridHeightScale } from "../../../../../components/CardGrid"
import { useProjectHover } from "../../../../../components/ProjectHoverSummary"
import { ProjectStageRow } from "../../../../../components/ProjectStage"
import { ProjectStatusControl } from "../../../../../components/ProjectStatus"
import { useSkillLink } from "../../../../../components/ProjectWorkflow"
import { usePopupDismiss } from "../../../../../components/usePopupDismiss"
import { useInterfaceLanguage, useTranslate } from "../../../../../i18n/language"
import { MachineLabel } from "../../../../../machines/MachineControls"
import { projectRoute } from "../../../../../machines/projectRoute"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import {
  useShowAnalysisSection,
  useShowProjectCardTimeline,
  useVisualLook,
} from "../../../../../preferences/preferences"
import { useTRPC } from "../../../../../trpc/react"
import { type ProjectSummary, useProjectThumbnail } from "../../../../../trpc/useProjectThumbnail"
import { LookCover } from "../../../../../visualLook/LookCover"
import { LookMark, type MarkKind } from "../../../../../visualLook/LookMark"
import { useProjectActivityState } from "../../../-ProjectActivity"
import { setPendingLaunch } from "../../../projects/-pendingLaunch"
import type { ProjectState } from "../../utils/deriveProjectState"
import { hashString, projectGradient, seedPalette } from "../../utils/projectGradient"
import { composeArtefactThumbnail } from "./composeArtefactThumbnail"
import { DigitalRainThumbnail } from "./DigitalRainThumbnail"
import { EditProjectDialog } from "./EditProjectDialog"
import { useGradientPlayState } from "./hooks/useGradientPlayState"
import { readImageFileAsDataUrl } from "./utils/readImageFileAsDataUrl"

/**
 * A single dashboard project card. Two stacked regions:
 *
 *   - a **header image area** — the project's thumbnail if it has one, else a
 *     baked noisy-gradient seeded from the project's persisted `{ seed, palette }`
 *     (`projects.gradient`). The card shows exactly one artwork; right-clicking the
 *     header's **Set thumbnail** action opens an artwork chooser: pick a local
 *     image (including animated `.gif`), generate a fresh gradient (a new seed
 *     and its OKLCH colors), create Digital Rain, or use a collage of project artefacts. Dropping an image
 *     also sets the thumbnail. Each artwork kind replaces the others (enforced
 *     server-side). A project with none yet gets a default gradient seeded from
 *     its id on first render and persists it, so it stays fixed thereafter.
 *   - an **info area** — the project name on its own full-width line, and below
 *     it a status badge from shared live agent activity. The status is idle, working, or waiting. An `active`
 *     project's gradient also drifts as a live activity cue.
 *
 * Clicking the card opens the project's route; right-clicking anywhere on it
 * opens the project menu at the pointer.
 */

const STATUS_LABEL: Record<ProjectState, string> = {
  idle: "No active agents",
  active: "Working",
  attention: "Waiting",
}

const STATUS_DOT: Record<ProjectState, string> = {
  idle: "border border-muted-foreground/50",
  active: "bg-emerald-500",
  attention: "bg-amber-500 motion-safe:animate-pulse",
}

/** The marker and its color in the ASCII and Halfdots looks. */
const STATUS_MARK: Record<ProjectState, { kind: MarkKind; color: string }> = {
  idle: { kind: "idle", color: "text-muted-foreground" },
  active: { kind: "working", color: "text-emerald-500" },
  attention: { kind: "waiting", color: "text-amber-500" },
}

/** Thumbnail height at the base card height; it scales with the card's height. */
const BASE_THUMBNAIL_PX = 128

const GRADIENT_LAYER_NAMES = ["a", "b", "c"] as const

// Compact, icon-forward card-action button — modeled on the Caffeine title-bar
// control (small, subtle, bordered, `text-xs`). Icon-only so all three actions fit
// on one row without wrapping; discoverability comes from the per-button
// `data-feature-label` / `data-feature-help` hover-help and the native `title`.
const CARD_ACTION_CLASS =
  "inline-flex h-7 flex-1 items-center justify-center rounded-md border border-border text-muted-foreground outline-none transition-colors hover:bg-accent/60 hover:text-hover-foreground focus-visible:bg-accent/60 disabled:cursor-not-allowed disabled:opacity-60"

/** The other machine a project card's project lives on. */
export interface CardMachine {
  machineId: string
  name: string
  /** The machine is disconnected (its label shows monitor-off). */
  offline: boolean
}

interface ProjectCardProps {
  project: ProjectSummary
  /**
   * The other machine the project lives on, or null for this Mac. A remote
   * card is rendered inside that machine's `MachineScope`, so its calls go to
   * that server; its links open the machine's views (`machineId`).
   */
  machine: CardMachine | null
  /**
   * The buttons chosen in Settings > Dashboard. They are read from this Mac's
   * settings by the Dashboard and passed in: a remote card's own calls go to
   * its machine's server, which holds that machine's setting, not this one.
   */
  shownButtons: ReadonlySet<ProjectCardButton>
}

export function ProjectCard({ project, machine, shownButtons }: ProjectCardProps) {
  const t = useTranslate()
  const trpc = useTRPC()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [isDragOver, setIsDragOver] = useState(false)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [choosingArtwork, setChoosingArtwork] = useState(false)
  const [editing, setEditing] = useState(false)
  const [showAnalysis] = useShowAnalysisSection()
  const [showCardTimeline] = useShowProjectCardTimeline()
  const [look] = useVisualLook()
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const artworkGenerationRef = useRef(0)
  const thumbnail = useProjectThumbnail(project, "card")
  const thumbnailHeight = Math.round(BASE_THUMBNAIL_PX * useCardGridHeightScale())

  const state = useProjectActivityState(project.id)
  const capabilitiesQuery = useQuery(trpc.projects.capabilities.queryOptions({ id: project.id }))
  const gitAvailable =
    !capabilitiesQuery.isError && (capabilitiesQuery.data?.git ?? project.defaultBranch !== null)
  const gitDisabledReason = capabilitiesQuery.isError
    ? `${t("Could not check Git availability:")} ${capabilitiesQuery.error.message}`
    : t("Initialize Git to use this Git-backed action.")

  const invalidateProjects = () => {
    setActionError(null)
    void queryClient.invalidateQueries({ queryKey: trpc.projects.list.queryKey() })
    void queryClient.invalidateQueries({ queryKey: trpc.projects.thumbnail.pathKey() })
  }
  const reportMutationError = (error: { message: string }) => setActionError(error.message)

  const setThumbnail = useMutation(
    trpc.projects.setThumbnail.mutationOptions({
      onSuccess: invalidateProjects,
      onError: reportMutationError,
    }),
  )
  const setGradient = useMutation(
    trpc.projects.setGradient.mutationOptions({
      onSuccess: invalidateProjects,
      onError: reportMutationError,
    }),
  )
  const setDigitalRain = useMutation(
    trpc.projects.setDigitalRain.mutationOptions({
      onSuccess: invalidateProjects,
      onError: reportMutationError,
    }),
  )
  const updateDetails = useMutation(
    trpc.projects.updateDetails.mutationOptions({
      onSuccess: () => {
        setEditing(false)
        invalidateProjects()
        void queryClient.invalidateQueries({
          queryKey: trpc.agents.projectChoice.queryKey({ projectId: project.id }),
        })
      },
    }),
  )
  const setArchived = useMutation(
    trpc.projects.setArchived.mutationOptions({
      onSuccess: invalidateProjects,
      onError: reportMutationError,
    }),
  )

  // A paper added in the LaTeX Editor with no project: its card offers only the paper.
  const paperOnly = project.metadata?.paperOnly === true
  // The Tasks, Analysis and LaTeX views follow the project's machine.
  const viewSearch =
    machine === null
      ? { projectId: project.id }
      : { machineId: machine.machineId, projectId: project.id }
  const openProject = () => {
    if (paperOnly) void navigate({ to: "/science/latex", search: viewSearch })
    else void navigate(projectRoute(machine?.machineId ?? null, project.id))
  }

  // Auto-research: record the launch intent and open the project **immediately** —
  // the project view picks the intent up on mount, runs the launch itself, and
  // attaches the returned session to its central panel (a failed launch surfaces
  // there). Navigating first means opening the project never waits on — nor gets
  // wedged by — the launch RPC.
  // Auto-research needs a linked skill; without one it asks for it in a popup instead.
  const autoResearchLink = useSkillLink("auto-research")
  const onAutoResearch = () => {
    if (!gitAvailable) return
    if (!autoResearchLink.linked) {
      autoResearchLink.chooseSkill()
      return
    }
    setPendingLaunch(project.id, { kind: "auto-research" })
    openProject()
  }

  // The Tasks, Analysis and LaTeX views follow the project's machine (`viewSearch`).
  const openTasks = () => void navigate({ to: "/science/tasks", search: viewSearch })
  const openAnalysis = () => void navigate({ to: "/science/analysis", search: viewSearch })
  const openLatex = () => void navigate({ to: "/science/latex", search: viewSearch })

  // Which card actions this card offers at all; Settings > Dashboard only chooses
  // whether an offered action is a button or a menu item.
  const offered: Record<ProjectCardButton, boolean> = {
    tasks: !paperOnly,
    analysis: showAnalysis && !paperOnly,
    latex: true,
    "auto-research": !paperOnly,
  }
  const isButton = (id: ProjectCardButton) => offered[id] && shownButtons.has(id)
  const menuActions: ProjectCardMenuAction[] = [
    { id: "tasks" as const, label: t("Tasks"), icon: ListTodo, onSelect: openTasks },
    { id: "analysis" as const, label: t("Analysis"), icon: ChartArea, onSelect: openAnalysis },
    { id: "latex" as const, label: t("LaTeX Editor"), icon: ScrollText, onSelect: openLatex },
    {
      id: "auto-research" as const,
      label: t("Auto-research"),
      icon: Telescope,
      onSelect: onAutoResearch,
      disabledReason: gitAvailable ? null : gitDisabledReason,
    },
  ].filter((action) => offered[action.id] && !shownButtons.has(action.id))

  const applyThumbnailFile = async (file: File | undefined) => {
    if (!file?.type.startsWith("image/")) return
    const generation = ++artworkGenerationRef.current
    setActionError(null)
    try {
      const dataUrl = await readImageFileAsDataUrl(file)
      if (generation !== artworkGenerationRef.current) return
      await setThumbnail.mutateAsync({ id: project.id, dataUrl })
    } catch (error) {
      if (generation === artworkGenerationRef.current) {
        setActionError(error instanceof Error ? error.message : t("Could not set this thumbnail."))
      }
    }
  }

  const onDrop = async (event: React.DragEvent) => {
    event.preventDefault()
    setIsDragOver(false)
    await applyThumbnailFile(event.dataTransfer.files[0])
  }

  const onFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = "" // allow re-selecting the same file later
    await applyThumbnailFile(file)
  }

  // Resolve the card's gradient source. A stored gradient wins; otherwise, when the
  // card has no thumbnail, the project id seeds a default with OKLCH colors from
  // that seed. The default is persisted below so it (and its palette) stays fixed
  // across restarts.
  //
  // One-time recolor: a stored gradient whose seed is the project id's hash is the
  // auto default (a user-generated one has a random seed). If its palette is not the
  // seed's OKLCH palette, it still holds the old theme colors, so it gets the new
  // colors once; after that the stored palette equals the seed's and nothing fires.
  const autoSeed = hashString(project.id)
  const canAutoGradient = !project.digitalRain && !thumbnail.hasThumbnail
  const autoPalette = useMemo(() => seedPalette(autoSeed), [autoSeed])
  const storedGradient = project.gradient
  const needsDefaultGradient =
    canAutoGradient &&
    (!storedGradient ||
      (storedGradient.seed === autoSeed && storedGradient.palette.join() !== autoPalette.join()))
  const defaultGradient = useMemo(
    () => (needsDefaultGradient ? { seed: autoSeed, palette: autoPalette } : null),
    [needsDefaultGradient, autoSeed, autoPalette],
  )
  const gradientSource = defaultGradient ?? storedGradient
  const artwork = gradientSource
    ? projectGradient(gradientSource.seed, gradientSource.palette)
    : null

  // Persist the default (or the recolor) exactly once: the mutation refreshes the
  // list, after which the stored palette matches and this no longer fires. A
  // remote card of a disconnected machine (shown from the cached list) waits
  // until the machine is back.
  const persistDefault = setGradient.mutate
  const machineOffline = machine?.offline === true
  const hover = useProjectHover({
    projectId: project.id,
    projectName: project.name,
    projectPath: null,
    offline: machineOffline,
  })
  useEffect(() => {
    if (!defaultGradient || machineOffline) return
    persistDefault({ id: project.id, gradient: defaultGradient })
  }, [defaultGradient, machineOffline, project.id, persistDefault])

  const generateGradient = () => {
    artworkGenerationRef.current += 1
    setActionError(null)
    const seed = Math.floor(Math.random() * 0x1_0000_0000)
    setGradient.mutate({ id: project.id, gradient: { seed, palette: seedPalette(seed) } })
  }

  const openFilePicker = () => {
    fileInputRef.current?.click()
  }

  const openArtworkChooser = () => {
    setMenu(null)
    setChoosingArtwork(true)
  }

  const chooseArtworkFile = () => {
    setChoosingArtwork(false)
    openFilePicker()
  }

  const chooseGradient = () => {
    setChoosingArtwork(false)
    generateGradient()
  }

  const chooseDigitalRain = () => {
    setChoosingArtwork(false)
    artworkGenerationRef.current += 1
    setActionError(null)
    setDigitalRain.mutate({ id: project.id, enabled: true })
  }

  /** Save a snapshot of recent project outputs as ordinary thumbnail artwork. */
  const chooseArtefacts = async (tiles: ArtefactTile[], ascii: boolean) => {
    setChoosingArtwork(false)
    const generation = ++artworkGenerationRef.current
    setActionError(null)
    await composeArtefactThumbnail(tiles, ascii).then(
      (dataUrl) => {
        if (generation === artworkGenerationRef.current) {
          setThumbnail.mutate({ id: project.id, dataUrl })
        }
      },
      () => {
        if (generation === artworkGenerationRef.current) {
          setActionError(t("Could not create the artefacts thumbnail."))
        }
      },
    )
  }

  const digitalRainCharactersQuery = useQuery({
    ...trpc.projects.digitalRainCharacters.queryOptions({ id: project.id }),
    enabled: project.digitalRain,
  })

  const openEditDialog = () => {
    setMenu(null)
    setEditing(true)
  }

  const saveDetails = (details: ProjectDetails) => {
    updateDetails.mutate({ id: project.id, details })
  }

  const setProjectHidden = () => {
    setMenu(null)
    setArchived.mutate({ id: project.id, archived: !project.archivedAt })
  }

  // The animated gradient layer (no-thumbnail header only). The play-state hook
  // pauses drift unless the project is active and the card is on-screen/focused,
  // toggling `animation-play-state` directly (no re-render).
  const gradientRef = useRef<HTMLDivElement | null>(null)
  // Another visual look has no gradient; switching back to Default starts it again.
  useGradientPlayState(gradientRef, state === "active" && look === "default")

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the card's nested title button remains the keyboard-accessible open control; right-clicking anywhere on this visual card exposes its pointer-positioned menu without adding a duplicate tab stop.
    <div
      data-testid="project-card"
      data-project-id={project.id}
      data-machine-id={machine?.machineId}
      data-state={state}
      data-hidden={Boolean(project.archivedAt)}
      className={cn(
        "ux-project-card group flex h-full flex-col overflow-hidden rounded-xl border border-border bg-card text-start",
        isDragOver && "border-brand ring-2 ring-brand/40",
        project.archivedAt && "opacity-60 saturate-50",
      )}
      {...hover.pointer}
      onContextMenu={(event) => {
        if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return
        hover.pointer.onContextMenu()
        event.preventDefault()
        setMenu({ x: event.clientX, y: event.clientY })
      }}
    >
      {autoResearchLink.popups}
      {/* Hidden picker for the "Set thumbnail" menu item; accepts images incl. `.gif`. */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => void onFileChange(event)}
        data-testid="project-card-thumbnail-input"
      />
      {/*
       * Header image + drop zone: the project's thumbnail, or a baked noisy
       * gradient when none is set. A plain click opens the project (mirroring the
       * info button below, so the whole card is clickable); dropping an image sets
       * the thumbnail; right-clicking anywhere on the card opens its menu.
       */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: drag-and-drop and right-click have no keyboard equivalent and no single semantic element; this region is a visual drop target that also opens the project on click, mirroring the keyboard-reachable info button. */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the click only mirrors the info button's navigation, which is the real keyboard-activable control; a key handler / extra tab stop here would be a redundant duplicate target. */}
      <div
        data-testid="project-card-image"
        className="relative isolate w-full shrink-0 overflow-hidden transition-[filter,height] group-hover:brightness-105 group-hover:contrast-105 group-hover:saturate-125"
        style={
          thumbnail.dataUrl
            ? { height: `${thumbnailHeight}px` }
            : {
                height: `${thumbnailHeight}px`,
                backgroundColor: project.digitalRain ? "#000" : "var(--muted)",
              }
        }
        onClick={openProject}
        onDragOver={(event) => {
          event.preventDefault()
          setIsDragOver(true)
        }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={(event) => void onDrop(event)}
      >
        {thumbnail.dataUrl ? (
          <img src={thumbnail.dataUrl} alt="" className="size-full object-cover" />
        ) : project.digitalRain ? (
          <>
            {/* Wait for the project's characters (or their failure, which falls back
                to default glyphs) so the first paint is the final one. */}
            {digitalRainCharactersQuery.isFetched && (
              <DigitalRainThumbnail
                characters={digitalRainCharactersQuery.data?.characters}
                animate={state === "active"}
              />
            )}
            {/* Black and white pixels are already at the limits of CSS contrast,
                so this subtle exposure layer makes the shared card-hover cue
                visibly perceptible on a Digital Rain thumbnail too. */}
            <div
              data-testid="project-card-digital-rain-hover"
              aria-hidden
              className="pointer-events-none absolute inset-0 bg-white/0 transition-colors group-hover:bg-white/[0.06]"
            />
          </>
        ) : look !== "default" && gradientSource ? (
          <LookCover
            look={look}
            seed={gradientSource.seed}
            palette={gradientSource.palette}
            animate={state === "active"}
            testId="project-card-look"
          />
        ) : artwork ? (
          <>
            {/* A stationary seeded base with three independently drifted, baked
                noisy-gradient fields. Only child transforms move; the card, base,
                and grain stay still, so the SVG filters never re-rasterize. */}
            <div
              data-testid="project-card-gradient"
              data-gradient-motion={artwork.variant.motion}
              data-gradient-seed={gradientSource?.seed}
              aria-hidden
              ref={gradientRef}
              className={`project-gradient-field project-gradient-motion-${artwork.variant.motion}`}
              style={
                {
                  backgroundColor: artwork.baseColor,
                  backgroundImage: artwork.background,
                  "--layer-a-duration": `${artwork.animation.durationSec}s`,
                  "--layer-b-duration": `${artwork.animation.durationSec + 2.5}s`,
                  "--layer-c-duration": `${artwork.animation.durationSec + 5}s`,
                  "--layer-a-delay": `${artwork.animation.delaySec}s`,
                  "--layer-b-delay": `${artwork.animation.delaySec - 0.7}s`,
                  "--layer-c-delay": `${artwork.animation.delaySec - 1.3}s`,
                } as React.CSSProperties
              }
            >
              {artwork.layerBackgrounds.map((backgroundImage, index) => {
                const name = GRADIENT_LAYER_NAMES[index]
                return (
                  <div
                    key={name}
                    data-testid="project-card-gradient-layer"
                    data-layer={name}
                    className={`project-gradient-layer project-gradient-layer-${name}`}
                    style={{ backgroundImage }}
                  />
                )
              })}
            </div>
            {/* Static grain over the fields: one baked noise image drawn once over the
                whole cover (no repeating tiles, which show as a mesh). */}
            <div
              data-testid="project-card-gradient-grain"
              aria-hidden
              className="pointer-events-none absolute inset-0 opacity-75 mix-blend-overlay"
              style={{
                backgroundImage: `url("${artwork.grainUrl}")`,
                backgroundSize: "100% 100%",
                backgroundRepeat: "no-repeat",
              }}
            />
          </>
        ) : null}
        {isDragOver ? (
          <div className="absolute inset-0 flex items-center justify-center bg-background/70 text-foreground text-xs">
            {t("Drop image to set thumbnail")}
          </div>
        ) : null}
      </div>

      {thumbnail.tooLarge ? (
        <WindowNotice
          role="alert"
          message={`${project.name}: ${t("Stored thumbnail is too large to display.")}`}
          action={
            <button
              type="button"
              className="underline"
              onClick={() => {
                artworkGenerationRef.current += 1
                setThumbnail.mutate({ id: project.id, dataUrl: null })
              }}
            >
              {t("Clear thumbnail")}
            </button>
          }
        />
      ) : null}
      {actionError ? (
        <WindowNotice
          role="alert"
          testId="project-card-error"
          message={`${project.name}: ${actionError}`}
          onDismiss={() => setActionError(null)}
        />
      ) : null}

      {/* The entire flexible card body above the action divider opens the project.
          The title remains a real button for keyboard access; reference links
          preserve their own navigation instead of bubbling into the project. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the nested title button is the keyboard-accessible target, and the container extends its click area into the otherwise inert flexible space. */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: keyboard activation comes from the nested title button; adding a second focus target would duplicate it. */}
      <div
        data-testid="project-card-body"
        className="flex min-h-0 flex-1 flex-col transition-[filter] group-hover:brightness-105"
        onClick={(event) => {
          if ((event.target as Element).closest("a")) return
          openProject()
        }}
      >
        <button
          type="button"
          {...hover.focus}
          data-testid="project-card-open"
          data-feature-label={project.name}
          data-feature-help={t(
            "Open this project workspace; right-click anywhere on the card to set a thumbnail or generate a new gradient",
          )}
          className="flex flex-col items-start gap-1.5 px-2.5 py-2 text-start outline-none transition-colors focus-visible:bg-accent/40"
        >
          {machine === null ? (
            <span
              data-testid="project-card-title"
              className="w-full min-w-0 truncate font-medium text-foreground text-sm"
            >
              {project.name}
            </span>
          ) : (
            // A project on another machine: its machine label at the end of the title line.
            <span className="flex w-full min-w-0 items-center gap-2">
              <span
                data-testid="project-card-title"
                className="min-w-0 flex-1 truncate font-medium text-foreground text-sm"
              >
                {project.name}
              </span>
              <MachineLabel name={machine.name} offline={machine.offline} />
            </span>
          )}
          <span
            data-testid="project-card-status"
            data-state={state}
            className="inline-flex max-w-full items-center gap-1.5 text-muted-foreground text-xs"
          >
            <LookMark
              kind={STATUS_MARK[state].kind}
              className={cn("size-3", STATUS_MARK[state].color)}
            >
              <span className={cn("size-2 shrink-0 rounded-full", STATUS_DOT[state])} aria-hidden />
            </LookMark>
            <span className="min-w-0 truncate">{t(STATUS_LABEL[state])}</span>
          </span>
        </button>

        {/* Show the project deadline and assigned tags below the title. */}
        {project.metadata ? <ProjectCardMetadata metadata={project.metadata} /> : null}
      </div>

      <div
        data-testid="project-card-actions"
        className="mt-auto flex items-center gap-1.5 border-border border-t p-1.5 transition-[filter] group-hover:brightness-105"
      >
        {paperOnly ? null : (
          <ProjectStatusControl
            projectId={project.id}
            projectName={project.name}
            lastOpenedAt={project.lastOpenedAt}
            variant="compact"
            testId="project-card-status-button"
            gitAvailable={gitAvailable}
            gitDisabledReason={gitDisabledReason}
          />
        )}
        {isButton("tasks") ? (
          <button
            type="button"
            data-testid="project-card-tasks"
            aria-label={`${t("Tasks")} ${project.name}`}
            title={t("Tasks")}
            data-feature-label={t("Tasks")}
            data-feature-help={t("Open this project's tasks")}
            className={CARD_ACTION_CLASS}
            onClick={openTasks}
          >
            <ListTodo className="size-4 shrink-0" aria-hidden />
          </button>
        ) : null}
        {isButton("analysis") ? (
          <button
            type="button"
            data-testid="project-card-analysis"
            aria-label={`${t("Analysis")} ${project.name}`}
            title={t("Analysis")}
            data-feature-label={t("Analysis")}
            data-feature-help={t("Open this project's analysis files")}
            className={CARD_ACTION_CLASS}
            onClick={openAnalysis}
          >
            <ChartArea className="size-4 shrink-0" aria-hidden />
          </button>
        ) : null}
        {isButton("latex") ? (
          <button
            type="button"
            data-testid="project-card-latex"
            aria-label={`${t("LaTeX Editor")} ${project.name}`}
            title={t("LaTeX Editor")}
            data-feature-label={t("LaTeX Editor")}
            data-feature-help={t("Open this project's paper in the LaTeX Editor")}
            className={CARD_ACTION_CLASS}
            onClick={openLatex}
          >
            <ScrollText className="size-4 shrink-0" aria-hidden />
          </button>
        ) : null}
        {isButton("auto-research") ? (
          <button
            type="button"
            data-testid="project-card-auto-research"
            aria-label={`${t("Auto-research")} ${project.name}`}
            title={gitAvailable ? t("Auto-research") : gitDisabledReason}
            data-feature-label={`${t("Auto-research")} ${project.name}`}
            data-feature-help={
              gitAvailable
                ? t(
                    "Open an isolated worktree agent session and seed a placeholder AUTORESEARCH.md",
                  )
                : gitDisabledReason
            }
            disabled={!gitAvailable}
            onClick={onAutoResearch}
            className={CARD_ACTION_CLASS}
          >
            <Telescope className="size-4 shrink-0" aria-hidden />
          </button>
        ) : null}
      </div>

      {showCardTimeline ? (
        <ProjectStageRow
          projectId={project.id}
          stage={project.metadata?.stage ?? null}
          testId="project-card-stage"
          className="justify-center px-2.5 pb-1.5"
        />
      ) : null}

      <ProjectCardMenu
        menu={menu}
        onClose={() => setMenu(null)}
        actions={menuActions}
        onChangeAutoResearchSkill={offered["auto-research"] ? autoResearchLink.chooseSkill : null}
        onSetThumbnail={machineOffline ? null : openArtworkChooser}
        onEditProject={openEditDialog}
        hidden={Boolean(project.archivedAt)}
        onSetHidden={setProjectHidden}
      />

      {choosingArtwork ? (
        <ProjectCardArtworkDialog
          projectId={project.id}
          onClose={() => setChoosingArtwork(false)}
          onChooseFile={chooseArtworkFile}
          onGenerateGradient={chooseGradient}
          onChooseDigitalRain={chooseDigitalRain}
          onChooseArtefacts={chooseArtefacts}
        />
      ) : null}

      {editing ? (
        <EditProjectDialog
          project={project}
          onClose={() => setEditing(false)}
          mode="edit"
          canPickPaperFolder={machine === null}
          pending={updateDetails.isPending}
          error={updateDetails.error?.message ?? null}
          onSave={saveDetails}
        />
      ) : null}
      {hover.tooltip}
    </div>
  )
}

/** Format an ISO `YYYY-MM-DD` deadline as a readable local date (no TZ shift). */
function formatDeadline(iso: string, language: string, due: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!match) return iso
  const [, year, month, day] = match
  const date = new Date(Number(year), Number(month) - 1, Number(day))
  return `${due} ${date.toLocaleDateString(language, { month: "short", day: "numeric", year: "numeric" })}`
}

/** Render the deadline and assigned tags. */
function ProjectCardMetadata({ metadata }: { metadata: ProjectMetadata }) {
  const [language] = useInterfaceLanguage()
  const t = useTranslate()
  const emojiTags = metadata.emojiTags ?? []
  const textTags = metadata.textTags ?? []
  const hasAny = Boolean(metadata.deadline) || emojiTags.length > 0 || textTags.length > 0
  if (!hasAny) return null

  return (
    <div
      data-testid="project-card-metadata"
      className="flex flex-col gap-1.5 px-2.5 pb-2 text-muted-foreground text-xs"
    >
      {metadata.deadline ? (
        <div data-testid="project-card-deadline" className="flex items-center gap-1.5">
          <CalendarClock className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 truncate">
            {formatDeadline(metadata.deadline, language, t("Due"))}
          </span>
        </div>
      ) : null}
      {emojiTags.length > 0 ? (
        <div data-testid="project-card-emoji-tags" className="flex flex-wrap gap-1 text-sm">
          {emojiTags.map((emoji) => (
            <span key={emoji} data-testid="project-card-emoji-tag">
              {emoji}
            </span>
          ))}
        </div>
      ) : null}
      {textTags.length ? (
        <div className="flex flex-wrap gap-1.5">
          {textTags.map((tag) => (
            <span
              key={tag.label}
              data-testid="project-card-text-tag"
              className="rounded-full bg-brand/15 px-2 py-1 text-xs text-foreground"
            >
              {tag.label}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/**
 * The right-click menu for a project card, positioned at the cursor. Its
 * artwork action opens the chooser for a local image (including animated `.gif`)
 * or a fresh seeded gradient. Closes on outside mousedown or Escape
 * (mirrors the sidebar's project context menu).
 */
/** A card action shown in the menu because Settings > Dashboard hides its button. */
interface ProjectCardMenuAction {
  id: ProjectCardButton
  label: string
  icon: typeof ListTodo
  onSelect: () => void
  /** Why the action cannot run now (shown as its tooltip), or null when it can. */
  disabledReason?: string | null
}

function ProjectCardMenu({
  menu,
  onClose,
  actions,
  onChangeAutoResearchSkill,
  onSetThumbnail,
  onEditProject,
  hidden,
  onSetHidden,
}: {
  menu: { x: number; y: number } | null
  onClose: () => void
  actions: ProjectCardMenuAction[]
  /** Null on a card that offers no Auto-research. */
  onChangeAutoResearchSkill: (() => void) | null
  onSetThumbnail: (() => void) | null
  onEditProject: () => void
  hidden: boolean
  onSetHidden: () => void
}) {
  const t = useTranslate()
  const rootRef = useRef<HTMLDivElement | null>(null)

  usePopupDismiss(menu !== null, [rootRef], onClose)

  if (!menu) return null
  return (
    <div
      ref={rootRef}
      data-testid="project-card-menu"
      role="menu"
      className="fixed z-50 w-64 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-xl"
      style={{ left: menu.x, top: menu.y }}
    >
      {actions.map(({ id, label, icon: Icon, onSelect, disabledReason }) => (
        <button
          key={id}
          type="button"
          role="menuitem"
          data-testid={`project-card-menu-${id}`}
          disabled={Boolean(disabledReason)}
          title={disabledReason ?? undefined}
          onClick={() => {
            onClose()
            onSelect()
          }}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm transition-colors hover:bg-accent/60 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <Icon className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 truncate">{label}</span>
        </button>
      ))}
      {onChangeAutoResearchSkill ? (
        <button
          type="button"
          role="menuitem"
          data-testid="project-card-menu-auto-research-skill"
          onClick={() => {
            onClose()
            onChangeAutoResearchSkill()
          }}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm transition-colors hover:bg-accent/60"
        >
          <FlaskConical className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 truncate">{t("Change Auto-research skill…")}</span>
        </button>
      ) : null}
      <button
        type="button"
        role="menuitem"
        data-testid="project-card-menu-thumbnail"
        onClick={onSetThumbnail ?? undefined}
        disabled={!onSetThumbnail}
        title={onSetThumbnail ? undefined : t("offline")}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm transition-colors enabled:hover:bg-accent/60 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <ImagePlus className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 truncate">{t("Set thumbnail…")}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        data-testid="project-card-menu-edit"
        onClick={onEditProject}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm transition-colors hover:bg-accent/60"
      >
        <Pencil className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 truncate">{t("Edit project…")}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        data-testid={hidden ? "project-card-menu-restore" : "project-card-menu-hide"}
        onClick={onSetHidden}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm transition-colors hover:bg-accent/60"
      >
        {hidden ? (
          <Eye className="size-4 shrink-0" aria-hidden />
        ) : (
          <EyeOff className="size-4 shrink-0" aria-hidden />
        )}
        <span className="min-w-0 truncate">{hidden ? t("Unhide project") : t("Hide project")}</span>
      </button>
    </div>
  )
}

function ProjectCardArtworkDialog({
  projectId,
  onClose,
  onChooseFile,
  onGenerateGradient,
  onChooseDigitalRain,
  onChooseArtefacts,
}: {
  projectId: string
  onClose: () => void
  onChooseFile: () => void
  onGenerateGradient: () => void
  onChooseDigitalRain: () => void
  onChooseArtefacts: (tiles: ArtefactTile[], ascii: boolean) => void
}) {
  const t = useTranslate()
  const [ascii, setAscii] = useState(false)
  const trpc = useTRPC()
  // Check once per chooser and use those same previews for the saved thumbnail.
  const tiles = useQuery({
    ...trpc.projects.artefactTiles.queryOptions({ id: projectId }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const available = tiles.isSuccess && !tiles.isFetching && tiles.data.length > 0
  const description = tiles.isError
    ? t("Unavailable")
    : tiles.isPending || tiles.isFetching
      ? t("Checking…")
      : available
        ? t("Create a collage of recent project files.")
        : t("No supported artefacts found in this project.")
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [onClose])

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the backdrop is a click-to-dismiss surface; Escape and the Cancel button provide keyboard-accessible dismissal.
    // biome-ignore lint/a11y/useKeyWithClickEvents: backdrop dismissal mirrors Escape, which is already handled by the dialog.
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={rootRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("Set thumbnail")}
        data-testid="project-card-artwork-dialog"
        className="w-full max-w-sm rounded-xl border border-border bg-card p-4 text-card-foreground shadow-xl"
      >
        <h2 className="font-medium text-foreground text-sm">{t("Set thumbnail")}</h2>
        <div className="mt-4 grid gap-2">
          <button
            type="button"
            data-testid="project-card-artwork-file"
            onClick={onChooseFile}
            className="flex items-center gap-3 rounded-lg border border-border p-3 text-start transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          >
            <ImagePlus className="size-5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium text-sm">{t("Choose image file")}</span>
              <span className="text-muted-foreground text-xs">
                {t("Use an image or animated GIF.")}
              </span>
            </span>
          </button>
          <button
            type="button"
            data-testid="project-card-artwork-gradient"
            onClick={onGenerateGradient}
            className="flex items-center gap-3 rounded-lg border border-border p-3 text-start transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          >
            <Sparkles className="size-5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium text-sm">{t("Generate new gradient")}</span>
              <span className="text-muted-foreground text-xs">
                {t("Create a new gradient with new colors.")}
              </span>
            </span>
          </button>
          <button
            type="button"
            data-testid="project-card-artwork-digital-rain"
            onClick={onChooseDigitalRain}
            className="flex items-center gap-3 rounded-lg border border-border p-3 text-start transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          >
            <span
              className="flex size-5 shrink-0 items-center justify-center rounded bg-black font-mono text-[10px] text-white"
              aria-hidden
            >
              01
            </span>
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium text-sm">{t("Digital Rain")}</span>
              <span className="text-muted-foreground text-xs">
                {t("Animate ASCII sampled from this project's files.")}
              </span>
            </span>
          </button>
          <button
            type="button"
            aria-label={t("Artefacts")}
            disabled={!available}
            onClick={() => available && onChooseArtefacts(tiles.data, ascii)}
            className="flex items-center gap-3 rounded-lg border border-border p-3 text-start transition-colors enabled:hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <LayoutGrid className="size-5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium text-sm">{t("Artefacts")}</span>
              <span className="text-muted-foreground text-xs">{description}</span>
            </span>
          </button>
          <label className="flex items-center gap-2 px-3 py-1 text-muted-foreground text-xs has-disabled:cursor-not-allowed has-disabled:opacity-50">
            <input
              type="checkbox"
              disabled={!available}
              checked={ascii}
              onChange={(event) => setAscii(event.target.checked)}
            />
            {t("ASCII mode")}
          </label>
          {tiles.isError && (
            <WindowNotice
              role="alert"
              testId="project-artefacts-read-error"
              message={t("Could not read project artefacts.")}
            />
          )}
        </div>
        <div className="mt-4 flex justify-end">
          <button
            type="button"
            data-testid="project-card-artwork-cancel"
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-muted-foreground text-sm transition-colors hover:bg-accent/60 hover:text-foreground"
          >
            {t("Cancel")}
          </button>
        </div>
      </div>
    </div>
  )
}
