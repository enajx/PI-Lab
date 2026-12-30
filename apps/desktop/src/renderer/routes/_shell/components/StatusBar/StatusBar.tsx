import { cn } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { useLocation, useNavigate, useParams, useRouter, useSearch } from "@tanstack/react-router"
import { Bot, Coffee, FolderGit2, GitBranch, Server, X } from "lucide-react"
import { type ReactNode, type Ref, useRef, useState } from "react"
import { useWaitingAgents } from "../../../../Attention/useAttentionItems"
import { nextCaffeineMode, useCaffeine } from "../../../../caffeine"
import { usePopupDismiss } from "../../../../components/usePopupDismiss"
import { DictationShortcut } from "../../../../dictation/DictationShortcut"
import { useTranslate } from "../../../../i18n/language"
import { appLabel } from "../../../../issueReport/issueForms"
import { localServerOff } from "../../../../machines/localServer"
import { CONNECTION_DOTS } from "../../../../machines/MachineControls"
import {
  MachineScope,
  type MachineSummary,
  useDeviceMachineSettings,
  useMachineState,
  useMachines,
} from "../../../../machines/machines"
import { projectRoute } from "../../../../machines/projectRoute"
import { WindowNotice } from "../../../../notifications/WindowNotice"
import { formatBinding, getBinding } from "../../../../shortcuts/shortcuts"
import { useTRPC } from "../../../../trpc/react"
import { useServerOnLinux } from "../../../../trpc/serverCapabilities"
import { useAgentStatus } from "../../-ProjectActivity"
import { rememberSettingsReturnRoute } from "../../-settingsReturnRoute"
import { IssueReportControl } from "../../titleBar/components/IssueReportControl"
import { MachineStatusPanel } from "../../titleBar/components/MachineStatusControl"
import { UxThemeMenu } from "./UxThemeMenu"
import { useViewProject } from "./viewProjectStore"
import { ZoomIndicator } from "./ZoomIndicator"

/** A narrow window gives the space to a session's usage. Settings and the header also show these items. */
const YIELDS_TO_USAGE = "group-has-[[data-testid=chat-usage]]/footer:max-[1200px]:hidden"

/** Same refresh rate as the project view's Code changes panel. */
const GIT_STATE_REFETCH_MS = 8_000

/** One small item of the bar: an icon and its text; `title` and `help` fill the "What's this?" box. */
function Item({
  testId,
  icon,
  title,
  help,
  className,
  onClick,
  disabled,
  expanded,
  dirty,
  children,
}: {
  testId: string
  icon: ReactNode
  title: string
  help: string
  className: string
  onClick: () => void
  disabled?: boolean
  expanded?: boolean
  dirty?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-expanded={expanded}
      data-dirty={dirty}
      data-testid={testId}
      title={title}
      data-feature-label={title}
      data-feature-help={help}
      className={cn(
        "inline-flex min-w-0 cursor-pointer items-center gap-1 rounded px-1 py-0.5 hover:bg-muted hover:text-foreground disabled:cursor-default",
        className,
      )}
    >
      {icon}
      <span className="truncate">{children}</span>
    </button>
  )
}

/** The bottom row: the selected project, the focused session's usage, then app controls. */
export function StatusBar({
  onOpenPalette,
  onHide,
  sessionSlot,
}: {
  onOpenPalette: () => void
  onHide: () => void
  sessionSlot: Ref<HTMLDivElement>
}) {
  const t = useTranslate()
  const navigate = useNavigate()
  const projectId = useViewProject()
  const sessions = useAgentStatus()
  const running = sessions.data ?? []
  const waiting = useWaitingAgents().length
  const { history } = useRouter()
  const onGraph = useLocation().pathname === "/agent-graph"
  /** The same click that opens the graph goes back to the view before it. */
  const toggleGraph = () => {
    if (onGraph && history.canGoBack()) history.back()
    else void navigate({ to: onGraph ? "/" : "/agent-graph" })
  }
  // Read the project and branch from the machine selected by the route.
  const params = useParams({ strict: false }) as { machineId?: string }
  const search = useSearch({ strict: false }) as { machineId?: string }
  const machineId = params.machineId ?? search.machineId ?? null
  return (
    <footer
      data-testid="window-status-bar"
      className="group/footer flex h-5 shrink-0 select-none items-center justify-between gap-4 bg-sidebar px-3 text-[10px] text-muted-foreground"
    >
      {/* Long names give way before the session's usage and the app controls. */}
      <div className="flex min-w-0 shrink-[9999] items-center gap-1">
        {projectId ? (
          <MachineScope machineId={machineId}>
            <ProjectItems projectId={projectId} machineId={machineId} />
          </MachineScope>
        ) : null}
      </div>
      <div ref={sessionSlot} className="flex flex-1" />
      <div className="flex min-w-0 items-center justify-end gap-1">
        <ZoomIndicator />
        <div className="flex shrink-0 items-center gap-1">
          {waiting > 0 ? (
            <Item
              testId="status-bar-needs-action"
              icon={<Bot className="size-3 shrink-0" aria-hidden />}
              title={t("Action needed")}
              help={t("Open Action needed to see which agents are waiting for you.")}
              className="shrink-0 font-medium text-[var(--panel-title,var(--primary))]"
              onClick={() => void navigate({ to: "/attention" })}
            >
              {`${waiting} ${waiting === 1 ? t("agent needs your attention") : t("agents need your attention")}`}
            </Item>
          ) : null}
          {sessions.error ? (
            <WindowNotice
              role="alert"
              testId="status-sessions-error"
              message={`${t("Could not check sessions:")} ${sessions.error.message}`}
            />
          ) : (
            <Item
              testId="status-bar-agents"
              icon={<Bot className="size-3 shrink-0" aria-hidden />}
              title={t("Running agents")}
              help={t("Open or close the agent graph.")}
              className="shrink-0"
              onClick={toggleGraph}
            >
              {`${running.length} ${running.length === 1 ? t("agent") : t("agents")}`}
            </Item>
          )}
        </div>
        <CaffeineItem />
        <HostsItem />
        <VersionItem />
        <UxThemeMenu />
        <IssueReportControl placement="footer" />
        <DictationShortcut testId="footer-dictation" />
        <Item
          testId="status-bar-palette-hint"
          icon={null}
          title={t("Command palette")}
          help={t("Click to search PI Lab's commands and projects.")}
          className="shrink-0"
          onClick={onOpenPalette}
        >
          {`${formatBinding(getBinding("command-palette"))} ${t("Commands")}`}
        </Item>
        <button
          type="button"
          aria-label={t("Hide status bar")}
          title={t("Hide status bar")}
          data-feature-label={t("Hide status bar")}
          data-feature-help={t("Show the status bar again from Settings or the command palette.")}
          className="inline-flex size-5 shrink-0 items-center justify-center rounded hover:bg-muted hover:text-foreground"
          onClick={onHide}
        >
          <X className="size-3" aria-hidden />
        </button>
      </div>
    </footer>
  )
}

/** The open project's name, and its Git branch with `*` when the working tree has changes. */
function ProjectItems({ projectId, machineId }: { projectId: string; machineId: string | null }) {
  const t = useTranslate()
  const navigate = useNavigate()
  const [branchOpen, setBranchOpen] = useState(false)
  const branchRef = useRef<HTMLDivElement | null>(null)
  usePopupDismiss(branchOpen, [branchRef], () => setBranchOpen(false))
  const trpc = useTRPC()
  const project = useQuery(trpc.projects.get.queryOptions({ id: projectId }))
  const git = useQuery(
    trpc.projects.gitState.queryOptions(
      { id: projectId },
      { refetchInterval: GIT_STATE_REFETCH_MS },
    ),
  )
  return (
    <>
      {project.data ? (
        <Item
          testId="status-bar-project"
          icon={<FolderGit2 className="size-3 shrink-0" aria-hidden />}
          title={t("Current project")}
          help={t("Open the project this view shows.")}
          className=""
          onClick={() => void navigate(projectRoute(machineId, projectId))}
        >
          {project.data.name}
        </Item>
      ) : null}
      {git.isError ? (
        <WindowNotice
          role="alert"
          testId="status-git-error"
          message={`${t("Could not read Git:")} ${git.error.message}`}
        />
      ) : git.data ? (
        <div ref={branchRef} className="relative flex min-w-0">
          <Item
            testId="status-bar-branch"
            icon={<GitBranch className="size-3 shrink-0" aria-hidden />}
            title={t("Git branch")}
            help={t("Show the project's branch and whether it has uncommitted changes.")}
            className=""
            dirty={git.data.dirty}
            expanded={branchOpen}
            onClick={() => setBranchOpen((current) => !current)}
          >
            {`${git.data.branch ?? t("detached HEAD")}${git.data.dirty ? "*" : ""}`}
          </Item>
          {branchOpen ? (
            <div
              role="dialog"
              aria-label={t("Git branch")}
              className="absolute start-0 bottom-6 z-50 w-64 rounded-lg border border-border bg-popover p-3 text-xs text-popover-foreground shadow-xl"
            >
              <h2 className="break-words font-semibold">{git.data.branch ?? t("detached HEAD")}</h2>
              <p className="mt-1">
                {git.data.dirty
                  ? t("The project has uncommitted changes.")
                  : t("The project has no uncommitted changes.")}
              </p>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  )
}

function CaffeineItem() {
  const t = useTranslate()
  const { status, setMode, isChanging } = useCaffeine()
  if (useServerOnLinux()) return null
  return (
    <Item
      testId="status-bar-caffeine"
      icon={<Coffee className="size-3 shrink-0" aria-hidden />}
      title={t("Caffeine")}
      help={t("Prevent the computer from sleeping. Click to cycle through off, on and auto.")}
      className="shrink-0"
      disabled={isChanging}
      onClick={() => setMode(nextCaffeineMode(status.mode))}
    >
      {`${t("Caffeine")} ${t(status.mode)}`}
    </Item>
  )
}

/** Show the same build label as Settings. */
function VersionItem() {
  const t = useTranslate()
  const navigate = useNavigate()
  const location = useLocation()
  const trpc = useTRPC()
  const info = useQuery(trpc.system.appInfo.queryOptions())
  if (info.error) {
    return (
      <WindowNotice
        role="alert"
        testId="status-version-error"
        message={`${t("Could not read the version:")} ${info.error.message}`}
      />
    )
  }
  if (!info.data) return null
  return (
    <Item
      testId="status-bar-version"
      icon={null}
      title={t("Channel and version")}
      help={t(
        "The PI Lab release channel and version you are running. Alpha builds show their git commit.",
      )}
      className={cn("shrink-0", YIELDS_TO_USAGE)}
      onClick={() => {
        rememberSettingsReturnRoute(location)
        void navigate({ to: "/settings", search: { section: "general" } })
      }}
    >
      {appLabel(info.data)}
    </Item>
  )
}

/** One remote machine's connection state as a dot (the hosts item's button). */
function MachineDot({ machine }: { machine: MachineSummary }) {
  const state = useMachineState(machine.machineId)
  return (
    <span
      data-testid="status-bar-machine-dot"
      data-state={state}
      className={cn("size-1.5 shrink-0 rounded-full", CONNECTION_DOTS[state])}
      aria-hidden
    />
  )
}

/**
 * `N hosts`: the machines this computer knows run a PI Lab server, with a dot for
 * the connection of each remote one. This Mac counts while its server is on. A click
 * lists them, and the SSH config's other hosts to install the server on.
 */
function HostsItem() {
  const t = useTranslate()
  const machines = useMachines(false)
  const settings = useDeviceMachineSettings()
  const [open, setOpen] = useState(false)
  const hostRef = useRef<HTMLDivElement | null>(null)
  usePopupDismiss(open, [hostRef], () => setOpen(false))
  if (machines === null || settings === null) return null
  const count = machines.length + (localServerOff() ? 0 : 1)
  return (
    <div ref={hostRef} className={cn("relative flex shrink-0 items-center", YIELDS_TO_USAGE)}>
      <button
        type="button"
        data-testid="status-bar-hosts"
        aria-expanded={open}
        title={t("Machines")}
        data-feature-label={t("Machines")}
        data-feature-help={t("The computers with a PI Lab server. Click to list them.")}
        onClick={() => setOpen((current) => !current)}
        className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-muted hover:text-foreground"
      >
        <Server className="size-3 shrink-0" aria-hidden />
        {`${count} ${count === 1 ? t("host") : t("hosts")}`}
        {machines.map((machine) => (
          <MachineDot key={machine.machineId} machine={machine} />
        ))}
      </button>
      {open ? (
        <MachineStatusPanel
          testId="status-bar-hosts-popover"
          className="fixed end-3 bottom-6"
          canAdd={settings.multiMachine}
          listHosts
          close={() => setOpen(false)}
        />
      ) : null}
    </div>
  )
}
