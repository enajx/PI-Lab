import type { Project, ProjectDetails } from "@pi-lab/local-db"
import { Button, cn } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { FilePlus2, FolderOpen, FolderPlus, GitFork, Plus, X } from "lucide-react"
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { createPortal } from "react-dom"
import { usePopupDismiss } from "../../../components/usePopupDismiss"
import { translateKnownError } from "../../../i18n/errors"
import { useInterfaceLanguage, useTranslate } from "../../../i18n/language"
import { localServerOff } from "../../../machines/localServer"
import {
  MachineScope,
  showMachineUi,
  useDeviceMachineSettings,
  useMachines,
} from "../../../machines/machines"
import { WindowNotice } from "../../../notifications/WindowNotice"
import { useTRPC } from "../../../trpc/react"
import { EditProjectDialog } from "../index/components/ProjectCard/EditProjectDialog"

/** `machineId`: the machine the project was created on (null: this Mac). */
export type OnAdded = (project: Project, machineId: string | null) => void

type AddProjectMenuProps =
  | {
      variant: "sidebar"
      collapsed: boolean
      onAdded: OnAdded
    }
  | {
      variant: "dashboard-card"
      onAdded: OnAdded
    }
  | {
      variant: "global"
      open: boolean
      onOpenChange: (open: boolean) => void
      onAdded: OnAdded
    }

type PendingProject =
  | { kind: "clone"; name: string; url: string; parentDir: string }
  | {
      kind: "template"
      name: string
      targetDir: string
      templateFiles: string[]
      externalFiles: string[]
    }

type Point = { x: number; y: number }

/** Minimum gap kept between the anchored menu and the window edges. */
const WINDOW_MARGIN = 8

/**
 * Shared Add Project chooser for every entry point. It owns the three creation
 * flows, loading state, error surface, and close/reset behavior so Dashboard and
 * Sidebar never drift into separate project-creation experiences.
 *
 * Once a machine is added, a machine picker (preset to this device's default
 * machine) chooses where the project is created: the flows below run against
 * that machine's server (MachineScope). The native folder dialog only browses
 * this Mac, so for another machine folders are typed as paths on it.
 */
export function AddProjectMenu(props: AddProjectMenuProps) {
  const t = useTranslate()
  const queryClient = useQueryClient()
  const machines = useMachines(false) ?? []
  const settings = useDeviceMachineSettings()
  const [localOpen, setLocalOpen] = useState(false)
  const [clickAnchor, setClickAnchor] = useState<Point | null>(null)
  // The machine picked in this opening of the menu; undefined: the preset.
  const [picked, setPicked] = useState<string | null | undefined>(undefined)
  const global = props.variant === "global"
  const controlledOpen = global ? props.open : null
  const onControlledOpenChange = global ? props.onOpenChange : null
  const open = controlledOpen ?? localOpen
  const setOpen = useCallback(
    (next: boolean): void => {
      if (!next) setPicked(undefined)
      if (onControlledOpenChange) {
        onControlledOpenChange(next)
        return
      }
      setLocalOpen(next)
    },
    [onControlledOpenChange],
  )
  const showPicker = showMachineUi(machines)
  const choices: Array<string | null> = [
    ...(localServerOff() ? [] : [null]),
    ...machines.map((machine) => machine.machineId),
  ]
  const preset = choices.includes(settings?.defaultMachine ?? null)
    ? (settings?.defaultMachine ?? null)
    : (choices[0] ?? null)
  const machineId = showPicker ? (picked === undefined ? preset : picked) : null
  const picker = showPicker ? (
    <label className="flex items-center justify-between gap-2 px-2 py-1 text-muted-foreground text-xs">
      <span>{t("Machine")}</span>
      <select
        data-testid="add-project-machine"
        aria-label={t("Machine")}
        data-feature-label={t("Machine")}
        data-feature-help={t("The machine the new project is created on.")}
        value={machineId ?? "local"}
        onChange={(event) => setPicked(event.target.value === "local" ? null : event.target.value)}
        className="h-7 min-w-0 rounded-md border border-border bg-background px-1.5 text-foreground text-xs"
      >
        {choices.map((choice) => (
          <option key={choice ?? "local"} value={choice ?? "local"}>
            {choice === null
              ? t("This Mac")
              : (machines.find((machine) => machine.machineId === choice)?.name ?? choice)}
          </option>
        ))}
      </select>
    </label>
  ) : null
  const onAdded = (project: Project) => {
    if (machineId !== null) {
      void queryClient.invalidateQueries({ queryKey: ["machine-projects", machineId] })
    }
    props.onAdded(project, machineId)
  }
  // Keyed by machine: another machine starts the chooser again on its own server.
  return (
    <MachineScope machineId={machineId}>
      <AddProjectMenuBody
        key={machineId ?? "local"}
        props={props}
        open={open}
        setOpen={setOpen}
        clickAnchor={clickAnchor}
        setClickAnchor={setClickAnchor}
        remote={machineId !== null}
        picker={picker}
        onAdded={onAdded}
      />
    </MachineScope>
  )
}

function AddProjectMenuBody({
  props,
  open,
  setOpen,
  clickAnchor,
  setClickAnchor,
  remote,
  picker,
  onAdded,
}: {
  props: AddProjectMenuProps
  open: boolean
  setOpen: (next: boolean) => void
  clickAnchor: Point | null
  setClickAnchor: (next: Point | null) => void
  /** The project is created on another machine: folders are typed paths there. */
  remote: boolean
  picker: ReactNode
  onAdded: (project: Project) => void
}) {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const trpc = useTRPC()
  const [setup, setSetup] = useState<PendingProject | null>(null)
  const [mode, setMode] = useState<"menu" | "clone" | "template" | "folder-path">("menu")
  // A folder on the other machine: the project folder, or the clone's parent folder.
  const [remotePath, setRemotePath] = useState("")
  const [highlight, setHighlight] = useState(0)
  const [url, setUrl] = useState("")
  const [templateName, setTemplateName] = useState("")
  const [parentPathInput, setTemplateParentPath] = useState<string | null>(null)
  const templateParentPath = parentPathInput ?? ""
  const [templateFiles, setTemplateFiles] = useState<string[]>([])
  const [externalFiles, setExternalFiles] = useState<string[]>([])
  const [templateInitialized, setTemplateInitialized] = useState(false)
  const [previewFilePath, setPreviewFilePath] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [anchorPlacement, setAnchorPlacement] = useState<Point | null>(null)
  const selectMenuItemRef = useRef<(index: number) => void>(() => {})
  const previewDelayRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const labelId = useId()
  const dashboardCard = props.variant === "dashboard-card"
  const collapsed = props.variant === "sidebar" && props.collapsed
  const global = props.variant === "global"
  const templateDialog = mode === "template"
  const anchored = dashboardCard && clickAnchor !== null && !templateDialog

  const onSuccess = (project: Project) => {
    setSetup(null)
    setOpen(false)
    onAdded(project)
  }
  const pickDirectory = useMutation(trpc.system.pickDirectory.mutationOptions())
  const openProject = useMutation(trpc.projects.add.mutationOptions({ onSuccess }))
  const cloneProject = useMutation(trpc.projects.clone.mutationOptions({ onSuccess }))
  const pickFile = useMutation(trpc.system.pickFile.mutationOptions())
  const templateProject = useMutation(
    trpc.projects.createFromTemplate.mutationOptions({
      onSuccess,
    }),
  )
  const projectList = useQuery({
    ...trpc.projects.list.queryOptions(),
    enabled: mode === "template",
  })
  const templateList = useQuery({
    ...trpc.template.list.queryOptions(),
    staleTime: 0,
    enabled: mode === "template",
  })
  const settings = useQuery({ ...trpc.settings.get.queryOptions(), enabled: mode === "template" })
  const updateTemplateSettings = useMutation(trpc.settings.updateProjectTemplate.mutationOptions())
  const previewQuery = useQuery({
    ...trpc.template.read.queryOptions({ relPath: previewFilePath ?? "" }),
    staleTime: 0,
    enabled: previewFilePath !== null,
  })

  const operations = [
    openProject,
    pickDirectory,
    pickFile,
    cloneProject,
    templateProject,
    updateTemplateSettings,
  ]
  const pending = operations.some((operation) => operation.isPending)
  // A previous failure must not hide the result of the user's latest action.
  const latest = operations.sort((a, b) => b.submittedAt - a.submittedAt)[0]
  const error = latest?.error

  // Place the menu's top-left corner at the click point, shifted left/up only as
  // far as needed to stay inside the window. Re-run when the step changes size.
  // biome-ignore lint/correctness/useExhaustiveDependencies: mode changes the menu size
  useLayoutEffect(() => {
    if (!anchored || !clickAnchor || !menuRef.current) {
      setAnchorPlacement(null)
      return
    }
    const { width, height } = menuRef.current.getBoundingClientRect()
    const next = {
      x: Math.max(
        WINDOW_MARGIN,
        Math.min(clickAnchor.x, window.innerWidth - width - WINDOW_MARGIN),
      ),
      y: Math.max(
        WINDOW_MARGIN,
        Math.min(clickAnchor.y, window.innerHeight - height - WINDOW_MARGIN),
      ),
    }
    setAnchorPlacement((current) =>
      current && current.x === next.x && current.y === next.y ? current : next,
    )
  }, [anchored, clickAnchor, mode, open, setup])

  useEffect(() => {
    if (open) return
    setClickAnchor(null)
    setSetup(null)
    setMode("menu")
    setHighlight(0)
    setUrl("")
    setRemotePath("")
    setTemplateName("")
    setTemplateParentPath(null)
    setTemplateFiles([])
    setExternalFiles([])
    setTemplateInitialized(false)
    setPreviewFilePath(null)
    pickDirectory.reset()
    pickFile.reset()
    openProject.reset()
    cloneProject.reset()
    templateProject.reset()
    updateTemplateSettings.reset()
  }, [
    open,
    pickDirectory.reset,
    pickFile.reset,
    openProject.reset,
    cloneProject.reset,
    templateProject.reset,
    updateTemplateSettings.reset,
    setClickAnchor,
  ])

  useEffect(() => {
    return () => {
      if (previewDelayRef.current) clearTimeout(previewDelayRef.current)
    }
  }, [])

  // The plain menu also takes title bar clicks. It stays open on window blur, since the
  // native folder picker it opens takes the focus.
  usePopupDismiss(open && !setup && mode === "menu", [rootRef, menuRef], () => setOpen(false))

  useEffect(() => {
    if (!open || setup) return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false)
      if (!global || mode !== "menu") return
      if (event.key === "ArrowDown") {
        event.preventDefault()
        setHighlight((current) => (current + 1) % 3)
      }
      if (event.key === "ArrowUp") {
        event.preventDefault()
        setHighlight((current) => (current + 2) % 3)
      }
      if (event.key === "Enter") {
        event.preventDefault()
        selectMenuItemRef.current(highlight)
      }
    }
    window.addEventListener("mousedown", onPointerDown)
    window.addEventListener("keydown", onKeyDown)
    return () => {
      window.removeEventListener("mousedown", onPointerDown)
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [global, highlight, mode, open, setOpen, setup])

  const addFolder = (path: string) => {
    openProject.mutate({
      path,
      details: {
        name: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path,
        typeId: "general",
        deadline: null,
        agentId: null,
        emojiTags: [],
        textTags: [],
      },
    })
  }
  const openFromFolder = () => {
    if (remote) {
      setMode("folder-path")
      return
    }
    pickDirectory.mutate(undefined, {
      onSuccess: (path) => {
        if (path) addFolder(path)
      },
    })
  }
  const submitClone = () => {
    const trimmed = url.trim()
    if (!trimmed) return
    const clone = (parentDir: string) =>
      setSetup({
        kind: "clone",
        url: trimmed,
        parentDir,
        name:
          trimmed
            .replace(/[\\/]+$/, "")
            .split(/[\\/:]/)
            .at(-1)
            ?.replace(/\.git$/i, "") ?? "",
      })
    if (remote) {
      if (remotePath.trim()) clone(remotePath.trim())
      return
    }
    pickDirectory.mutate(undefined, {
      onSuccess: (parentDir) => {
        if (parentDir) clone(parentDir)
      },
    })
  }
  const startFromTemplate = () => {
    setMode("template")
  }
  const defaultTemplateFiles = templateList.data ?? []

  useEffect(() => {
    if (
      mode !== "template" ||
      templateInitialized ||
      !templateList.data ||
      !settings.data ||
      !projectList.data
    ) {
      return
    }
    const configured = settings.data.projectTemplate.initializationMarkdownFiles
    const available = new Set(defaultTemplateFiles.map((file) => file.relPath))
    setTemplateFiles(configured.filter((file) => available.has(file)))
    const defaultPath =
      settings.data.projectTemplate.defaultTemplateParentPath ??
      commonProjectParent(projectList.data) ??
      ""
    // The user may have entered or cleared the location while the defaults loaded.
    setTemplateParentPath((current) => current ?? defaultPath)
    setTemplateInitialized(true)
  }, [
    defaultTemplateFiles,
    mode,
    projectList.data,
    settings.data,
    templateInitialized,
    templateList.data,
  ])

  const pickTemplateLocation = () => {
    pickDirectory.mutate(undefined, { onSuccess: (path) => path && setTemplateParentPath(path) })
  }
  const pickTemplateFile = () => {
    pickFile.mutate(undefined, {
      onSuccess: (path) => {
        if (!path) return
        setExternalFiles((current) => (current.includes(path) ? current : [...current, path]))
      },
    })
  }
  const submitTemplate = () => {
    const name = templateName.trim()
    const parentPath = templateParentPath.trim()
    if (!name || !parentPath || /[\\/]/.test(name)) return
    setSetup({
      kind: "template",
      name,
      targetDir: joinPath(parentPath, name),
      templateFiles,
      externalFiles,
    })
  }
  const addProject = (details: ProjectDetails) => {
    if (!setup || pending) return
    if (setup.kind === "clone")
      cloneProject.mutate({ url: setup.url, parentDir: setup.parentDir, details })
    else
      templateProject.mutate({
        targetDir: setup.targetDir,
        templateFiles: setup.templateFiles,
        externalFiles: setup.externalFiles,
        details,
      })
  }
  const cancelSetup = () => {
    if (pending) return
    setSetup(null)
    setOpen(false)
  }
  const saveDefaultTemplateLocation = () => {
    const path = templateParentPath.trim()
    if (!path) return
    updateTemplateSettings.mutate({ defaultTemplateParentPath: path })
  }
  const previewAfterHover = (relPath: string) => {
    if (previewDelayRef.current) clearTimeout(previewDelayRef.current)
    previewDelayRef.current = setTimeout(() => {
      setPreviewFilePath(relPath)
      previewDelayRef.current = null
    }, 1000)
  }
  const cancelHoverPreview = () => {
    if (previewDelayRef.current) clearTimeout(previewDelayRef.current)
    previewDelayRef.current = null
  }
  selectMenuItemRef.current = (index) => {
    if (index === 0) openFromFolder()
    if (index === 1) setMode("clone")
    if (index === 2) startFromTemplate()
  }

  // The anchored menu is portaled to <body> so `fixed` is relative to the window
  // even when a Dashboard ancestor has a transform.
  const renderMenu = (menu: React.ReactNode) =>
    anchored ? createPortal(menu, document.body) : menu

  return (
    <div
      ref={rootRef}
      data-testid={dashboardCard ? "new-project-card" : undefined}
      className={cn(
        global
          ? templateDialog || setup
            ? "fixed inset-0 z-50"
            : "fixed top-[12vh] left-1/2 z-50 -translate-x-1/2"
          : "relative",
        dashboardCard && "min-w-0",
      )}
    >
      {dashboardCard ? (
        <button
          type="button"
          data-testid="dashboard-add-project"
          aria-label={t("New project")}
          aria-haspopup="menu"
          aria-expanded={open}
          data-feature-label={t("New project")}
          data-feature-help={t(
            "Open a folder, clone a repository, or create a project from the template",
          )}
          onClick={(event) => {
            // detail is 0 for keyboard-triggered clicks, which have no pointer position.
            setClickAnchor(
              event.detail > 0 && !open ? { x: event.clientX, y: event.clientY } : null,
            )
            setOpen(!open)
          }}
          className="ux-project-card group flex h-full min-h-0 w-full flex-col items-center justify-center gap-2 rounded-xl border border-border/60 border-dashed bg-muted/15 px-5 text-center text-muted-foreground shadow-sm transition-colors hover:border-border hover:bg-muted/30 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="flex size-9 items-center justify-center rounded-full border border-border/60 bg-background/50 transition-colors group-hover:border-border">
            <FolderPlus className="size-4" aria-hidden />
          </span>
          <span className="font-medium text-sm">{t("New project")}</span>
          <span className="text-xs">{t("Open, clone, or start from your template")}</span>
        </button>
      ) : props.variant === "sidebar" ? (
        <Button
          data-testid="add-project"
          variant="ghost"
          size="sm"
          aria-haspopup="menu"
          aria-expanded={open}
          className={cn(
            "ux-nav-row w-full text-sm",
            collapsed ? "justify-center px-0" : "justify-start px-2",
          )}
          title={collapsed ? t("Add project") : undefined}
          data-feature-label={t("Add project")}
          data-feature-help={t(
            "Open a folder, clone a repository, or create a project from the template",
          )}
          onClick={() => setOpen(!open)}
        >
          <FolderPlus aria-hidden />
          {collapsed ? null : t("Add project")}
        </Button>
      ) : null}

      {open && !setup ? (
        <>
          {global || templateDialog ? (
            <button
              type="button"
              aria-label={t("Close New/Add Project")}
              className="fixed inset-0 z-40 bg-black/40"
              onClick={() => setOpen(false)}
            />
          ) : null}
          {renderMenu(
            <div
              ref={menuRef}
              data-testid="add-project-menu"
              style={
                anchored
                  ? {
                      left: anchorPlacement?.x ?? clickAnchor?.x,
                      top: anchorPlacement?.y ?? clickAnchor?.y,
                    }
                  : undefined
              }
              role="menu"
              aria-labelledby={labelId}
              className={cn(
                "z-50 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-xl",
                global
                  ? templateDialog
                    ? "fixed top-1/2 left-1/2 w-[min(38rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2"
                    : "relative w-[min(36rem,calc(100vw-2rem))]"
                  : templateDialog
                    ? "fixed top-1/2 left-1/2 w-[min(38rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2"
                    : anchored
                      ? "fixed w-64"
                      : dashboardCard
                        ? "top-1/2 left-1/2 w-64 -translate-x-1/2 -translate-y-1/2"
                        : "bottom-11 left-0 w-64",
                !global && !templateDialog && !anchored && "absolute",
              )}
            >
              {mode !== "template" ? (
                <p id={labelId} className="px-2 py-1 font-medium text-muted-foreground text-xs">
                  {t("New/Add Project")}
                </p>
              ) : null}
              {mode === "menu" ? picker : null}

              {mode === "folder-path" ? (
                <form
                  className="flex flex-col gap-2 p-1.5"
                  onSubmit={(event) => {
                    event.preventDefault()
                    if (remotePath.trim() && !pending) addFolder(remotePath.trim())
                  }}
                >
                  <label
                    className="font-medium text-muted-foreground text-xs"
                    htmlFor={`${labelId}-path`}
                  >
                    {t("Folder on that machine")}
                  </label>
                  <input
                    id={`${labelId}-path`}
                    data-testid="add-project-remote-path"
                    type="text"
                    value={remotePath}
                    onChange={(event) => setRemotePath(event.target.value)}
                    placeholder="/Users/me/projects/my-project"
                    className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm outline-none focus:border-ring"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    data-testid="add-project-remote-path-submit"
                    disabled={pending || remotePath.trim().length === 0}
                  >
                    {t("Add project")}
                  </Button>
                </form>
              ) : null}

              {mode === "menu" ? (
                <>
                  <MenuItem
                    testId="add-project-folder"
                    icon={FolderOpen}
                    label={t("Open from folder")}
                    description={t("Add an existing local project folder to PI Lab.")}
                    onClick={openFromFolder}
                    disabled={pending}
                    selected={global && highlight === 0}
                  />
                  <MenuItem
                    testId="add-project-clone"
                    icon={GitFork}
                    label={t("Clone from git repo")}
                    description={t("Clone a Git repository into a folder and add it as a project.")}
                    onClick={() => setMode("clone")}
                    disabled={pending}
                    selected={global && highlight === 1}
                  />
                  <MenuItem
                    testId="add-project-template"
                    icon={FilePlus2}
                    label={t("Start from template")}
                    description={t(
                      "Create a new project folder from PI Lab's configured template.",
                    )}
                    onClick={startFromTemplate}
                    disabled={pending}
                    selected={global && highlight === 2}
                  />
                </>
              ) : null}

              {mode === "clone" ? (
                <form
                  data-testid="add-project-clone-form"
                  className="flex flex-col gap-2 p-1.5"
                  onSubmit={(event) => {
                    event.preventDefault()
                    submitClone()
                  }}
                >
                  <label
                    className="font-medium text-muted-foreground text-xs"
                    htmlFor={`${labelId}-url`}
                  >
                    {t("Git repository URL")}
                  </label>
                  {remote ? (
                    <input
                      data-testid="add-project-clone-parent"
                      aria-label={t("Parent folder on that machine")}
                      type="text"
                      value={remotePath}
                      onChange={(event) => setRemotePath(event.target.value)}
                      placeholder={t("Parent folder on that machine")}
                      className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm outline-none focus:border-ring"
                    />
                  ) : null}
                  <input
                    id={`${labelId}-url`}
                    data-testid="add-project-clone-url"
                    data-feature-label={t("Git repository URL")}
                    data-feature-help={t(
                      "Enter the Git repository to clone into a new local project folder.",
                    )}
                    type="text"
                    value={url}
                    onChange={(event) => setUrl(event.target.value)}
                    placeholder="https://github.com/owner/repo.git"
                    className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm outline-none focus:border-ring"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    data-feature-label={t("Choose folder and clone")}
                    data-feature-help={t(
                      "Choose a destination folder, clone the repository, and add it to PI Lab.",
                    )}
                    disabled={
                      pending || url.trim().length === 0 || (remote && remotePath.trim() === "")
                    }
                  >
                    {remote ? t("Clone") : t("Choose folder & clone")}
                  </Button>
                </form>
              ) : null}

              {mode === "template" ? (
                <form
                  data-testid="add-project-template-form"
                  className="flex max-h-[70vh] w-full flex-col gap-4 overflow-y-auto p-3"
                  onSubmit={(event) => {
                    event.preventDefault()
                    submitTemplate()
                  }}
                >
                  <div>
                    <h2 className="font-semibold text-base">{t("Start from template")}</h2>
                    <p className="mt-1 text-muted-foreground text-xs">
                      {t("Choose the project details and Markdown files to start with.")}
                    </p>
                  </div>

                  <label className="flex flex-col gap-1.5 text-sm">
                    <span className="font-medium">{t("Project name")}</span>
                    <input
                      data-testid="add-project-template-name"
                      value={templateName}
                      onChange={(event) => setTemplateName(event.target.value)}
                      placeholder={t("My research project")}
                      className="w-full rounded-md border border-border bg-background px-2 py-1.5 outline-none focus:border-ring"
                    />
                  </label>

                  <div className="flex flex-col gap-1.5 text-sm">
                    <span className="font-medium">{t("Location")}</span>
                    <div className="flex gap-2">
                      <input
                        data-testid="add-project-template-location"
                        value={templateParentPath}
                        onChange={(event) => setTemplateParentPath(event.target.value)}
                        placeholder={t("Choose a folder")}
                        className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1.5 outline-none focus:border-ring"
                      />
                      {remote ? null : (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={pickTemplateLocation}
                          disabled={pending}
                        >
                          {t("Choose")}
                        </Button>
                      )}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="w-fit px-1 text-xs"
                      onClick={saveDefaultTemplateLocation}
                      disabled={pending || templateParentPath.trim().length === 0}
                    >
                      {t("Make this the default location")}
                    </Button>
                  </div>

                  <div className="flex flex-col gap-1.5 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{t("Files to include")}</span>
                      {remote ? null : (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-6 px-1.5 text-xs"
                          onClick={pickTemplateFile}
                          disabled={pending}
                        >
                          <Plus className="size-3" aria-hidden />
                          {t("Add file")}
                        </Button>
                      )}
                    </div>
                    <div
                      data-testid="add-project-template-files"
                      className="rounded-md border border-border"
                    >
                      {templateList.isLoading ? (
                        <p className="px-2 py-2 text-muted-foreground text-xs">
                          {t("Loading template files…")}
                        </p>
                      ) : null}
                      {templateFiles.map((relPath) => (
                        <InitializationFileRow
                          key={`template:${relPath}`}
                          name={relPath}
                          onPreviewStart={() => previewAfterHover(relPath)}
                          onPreviewCancel={cancelHoverPreview}
                          onPreview={() => {
                            cancelHoverPreview()
                            setPreviewFilePath(relPath)
                          }}
                          onRemove={() =>
                            setTemplateFiles((current) =>
                              current.filter((file) => file !== relPath),
                            )
                          }
                        />
                      ))}
                      {externalFiles.map((filePath) => (
                        <InitializationFileRow
                          key={`external:${filePath}`}
                          name={fileName(filePath)}
                          onRemove={() =>
                            setExternalFiles((current) =>
                              current.filter((file) => file !== filePath),
                            )
                          }
                        />
                      ))}
                      {!templateList.isLoading &&
                      templateFiles.length + externalFiles.length === 0 ? (
                        <p className="px-2 py-2 text-muted-foreground text-xs">
                          {t("No Markdown files selected.")}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex justify-end gap-2 border-border border-t pt-3">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setMode("menu")}
                      disabled={pending}
                    >
                      {t("Back")}
                    </Button>
                    <Button
                      type="submit"
                      size="sm"
                      disabled={
                        pending ||
                        templateName.trim().length === 0 ||
                        templateParentPath.trim().length === 0 ||
                        /[\\/]/.test(templateName.trim())
                      }
                    >
                      {t("Create project")}
                    </Button>
                  </div>
                </form>
              ) : null}

              {error && !pending ? (
                <WindowNotice
                  role="alert"
                  testId="add-project-error"
                  message={translateKnownError(language, error.message)}
                  key={latest?.submittedAt}
                />
              ) : null}
            </div>,
          )}
          {previewFilePath ? (
            <div
              data-testid="template-file-preview-overlay"
              className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-6"
              role="dialog"
              aria-modal="true"
              aria-label={`${t("Preview")} ${previewFilePath}`}
              tabIndex={-1}
              onClick={(event) => {
                if (event.target === event.currentTarget) setPreviewFilePath(null)
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") setPreviewFilePath(null)
              }}
            >
              <div className="flex max-h-[75vh] w-[min(48rem,calc(100vw-3rem))] flex-col overflow-hidden rounded-lg border border-border bg-popover shadow-xl">
                <div className="flex items-center justify-between gap-3 border-border border-b px-4 py-3">
                  <span className="truncate font-mono text-sm">{previewFilePath}</span>
                  <button
                    type="button"
                    aria-label={t("Close preview")}
                    className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                    onClick={() => setPreviewFilePath(null)}
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                </div>
                <pre className="min-h-0 overflow-y-auto whitespace-pre-wrap break-words p-4 font-mono text-xs leading-relaxed">
                  {previewQuery.isLoading
                    ? t("Loading…")
                    : previewQuery.data?.exists
                      ? previewQuery.data.content
                      : t("This template file no longer exists.")}
                </pre>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
      {setup ? (
        <EditProjectDialog
          mode="add"
          canPickPaperFolder
          project={{ name: setup.name, typeId: "general", metadata: null, agentConfig: null }}
          pending={pending}
          error={
            error && (latest === cloneProject || latest === templateProject)
              ? translateKnownError(language, error.message)
              : null
          }
          onClose={cancelSetup}
          onSave={addProject}
        />
      ) : null}
    </div>
  )
}

function InitializationFileRow({
  name,
  onRemove,
  onPreviewStart,
  onPreviewCancel,
  onPreview,
}: {
  name: string
  onRemove: () => void
  onPreviewStart?: () => void
  onPreviewCancel?: () => void
  onPreview?: () => void
}) {
  const t = useTranslate()
  return (
    <div className="flex items-center gap-2 border-border border-b px-2 py-1.5 text-xs last:border-b-0">
      <button
        type="button"
        className={cn(
          "min-w-0 flex-1 truncate text-left font-mono",
          onPreview && "cursor-pointer hover:text-foreground",
        )}
        onPointerEnter={onPreviewStart}
        onPointerLeave={onPreviewCancel}
        onClick={onPreview}
      >
        {name}
      </button>
      <button
        type="button"
        aria-label={`${t("Remove")} ${name}`}
        className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        onClick={(event) => {
          event.stopPropagation()
          onRemove()
        }}
      >
        <X className="size-3" aria-hidden />
      </button>
    </div>
  )
}

function commonProjectParent(projects: Array<Pick<Project, "repoPath">>): string | null {
  if (projects.length === 0) return null
  const parents = projects.map((project) => parentPath(project.repoPath))
  const first = parents[0]
  return first && parents.every((parent) => parent === first) ? first : null
}

function parentPath(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "")
  const index = normalized.lastIndexOf("/")
  return index > 0 ? normalized.slice(0, index) : ""
}

function joinPath(parent: string, name: string): string {
  return `${parent.replace(/[\\/]+$/, "")}/${name}`
}

function fileName(path: string): string {
  const normalized = path.replace(/\\/g, "/")
  return normalized.slice(normalized.lastIndexOf("/") + 1)
}

function MenuItem({
  testId,
  icon: Icon,
  label,
  description,
  onClick,
  disabled,
  selected,
}: {
  testId: string
  icon: typeof FolderOpen
  label: string
  description: string
  onClick: () => void
  disabled: boolean
  selected: boolean
}) {
  return (
    <button
      type="button"
      role="menuitem"
      data-testid={testId}
      data-feature-label={label}
      data-feature-help={description}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm transition-colors hover:bg-accent disabled:opacity-50",
        selected && "bg-accent",
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">{label}</span>
    </button>
  )
}
