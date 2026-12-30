import { isPiAgent } from "@pi-lab/shared/agents/catalog"
import { AGENT_EFFORT_LEVELS, AGENT_PERMISSIONS as MODES } from "@pi-lab/shared/agents/command"
import { findModel, groupModels, modelAtEffort } from "@pi-lab/shared/agents/modelEffort"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useState } from "react"
import { z } from "zod"
import { modelLabel } from "../../shared/chatModels"
import { useTranslate } from "../i18n/language"
import { localServerOff } from "../machines/localServer"
import { machineRuntime } from "../machines/machineRuntime"
import { MACHINES_QUERY_KEY, useMachineScope } from "../machines/machines"
import { projectRoute } from "../machines/projectRoute"
import { WindowNotice } from "../notifications/WindowNotice"
import { setPendingTaskSession } from "../routes/_shell/projects/-pendingTaskSession"
import { AddMachineForm } from "../routes/_shell/settings/components/MachinesSection"
import { createPiLabTrpcClient, desktopIpc } from "../trpc/client"
import { startOnce } from "../trpc/launch"
import { useTRPC, useTRPCClient } from "../trpc/react"
import { SETUP_AGENT_IDS } from "./AgentRun/AgentRun"
import { PermissionOptions, preferredPermission } from "./ApprovalChoices"
import { SegmentedToggle } from "./SegmentedToggle"

export type BuildPlace = "main" | "worktree"
export const launchChoiceSchema = z.object({
  sessionMode: z.enum(["terminal", "chat"]).optional(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  permissionMode: z.string(),
  sandbox: z.string().nullable(),
  approvalPolicy: z.string().nullable(),
  branch: z.string().nullable(),
})
type Target = { machineId: string | null; projectId: string }
export type LaunchChoice = z.infer<typeof launchChoiceSchema> & {
  target?: Target
  rememberPermission?: boolean
}

/** Connect through the selected machine's PI Lab server, including when returning to this Mac. */
export function targetClient(target: Pick<Target, "machineId">) {
  return target.machineId ? machineRuntime(target.machineId).client : createPiLabTrpcClient()
}

type StartProps = {
  projectId: string
  agentId: string
  autonomous: boolean
  dialog: boolean
  gitAvailable: boolean
  onStart: (place: BuildPlace, choice: LaunchChoice) => Promise<void>
  machineField?: ReactNode
  onStarted?: (mode: LaunchChoice["sessionMode"]) => void
  onMachineChange?: (away: boolean) => void
  onModelChange?: (model: string | null) => void
  children: (start: () => void, disabled: boolean, remote?: boolean) => ReactNode
}

/** Saved chats belong to one machine. Never apply a remembered destination to them. */
export function AgentStart(props: StartProps & { currentMachineOnly?: boolean }) {
  return props.currentMachineOnly ? (
    <PickerFields key={props.agentId} {...props} target={null} terminalHandoff />
  ) : (
    <MachinePicker {...props} />
  )
}

/** Keep the machine selected when the user changes agent in the same dialog. */
function MachinePicker(props: StartProps) {
  const t = useTranslate()
  const source = useMachineScope()?.machineId ?? "local"
  const preference = `pi-lab.agentStart.${source}.${props.projectId}.machine`
  const [selected, select] = useState(() => localStorage.getItem(preference) ?? source)
  const machines = useQuery({
    queryKey: MACHINES_QUERY_KEY,
    queryFn: () => desktopIpc().desktop.machines.list.query(),
    retry: false,
  })
  const hosts = useQuery({
    queryKey: ["desktop", "machines", "sshHosts"],
    queryFn: () => desktopIpc().desktop.machines.sshHosts.query(),
    retry: false,
  })
  const otherHosts = machines.data
    ? (hosts.data ?? []).filter((host) => !machines.data.some((m) => m.sshHost === host))
    : []
  const host = selected.startsWith("ssh:") ? selected.slice(4) : null
  const same = selected === source
  const changed = props.onMachineChange
  useEffect(() => changed?.(!same), [changed, same])
  const known =
    selected === "local" ? !localServerOff() : machines.data?.some((m) => m.machineId === selected)
  const machineField = (
    <label className="block min-w-0 text-xs in-data-compact:text-[11px]">
      {t("Machine")}
      <select
        data-testid="start-machine"
        className={SELECT}
        value={selected}
        onChange={(e) => select(e.target.value)}
      >
        {!localServerOff() && <option value="local">{t("This Mac")}</option>}
        {machines.data?.map((m) => (
          <option key={m.machineId} value={m.machineId}>
            {m.name}
          </option>
        ))}
        {otherHosts.length > 0 && (
          <optgroup label={t("Other Hosts")}>
            {otherHosts.map((name) => (
              <option key={name} value={`ssh:${name}`}>
                {name}
              </option>
            ))}
          </optgroup>
        )}
        {!known && !host && (
          <option disabled value={selected}>
            {t("Unavailable")}
          </option>
        )}
      </select>
    </label>
  )
  const common = {
    ...props,
    machineField,
    onStart: async (place: BuildPlace, choice: LaunchChoice) => {
      await props.onStart(place, choice)
      localStorage.setItem(preference, selected)
    },
  }
  return (
    <>
      {!same && !known && machineField}
      {hosts.error && !host && (
        <WindowNotice
          role="alert"
          testId="agent-hosts-error"
          message={`${t("Could not read ~/.ssh/config")} ${hosts.error.message}`}
        />
      )}
      {host && (
        <div className={MACHINE_FORM}>
          <AddMachineForm
            key={host}
            initialHost={host}
            onAdded={(machine) => select(machine.machineId)}
          />
        </div>
      )}
      {machines.error && (
        <WindowNotice role="alert" testId="agent-machines-error" message={machines.error.message} />
      )}
      {same && source !== "local" && MODES[props.agentId] ? (
        <TargetPicker
          key={props.agentId}
          {...common}
          source={source}
          sourceId={props.projectId}
          target={{ machineId: source, projectId: props.projectId }}
        />
      ) : same ? (
        <PickerFields key={props.agentId} {...common} target={null} />
      ) : known ? (
        <ProjectCopy key={selected} {...common} source={source} selected={selected} />
      ) : (
        props.children(() => {}, true, true)
      )}
    </>
  )
}

/** A remembered link is usable only while both checkouts still name the same origin. */
function ProjectCopy(props: StartProps & { source: string; selected: string }) {
  const { source, selected, projectId, agentId, children } = props
  const machineId = selected === "local" ? null : selected
  const t = useTranslate()
  const sourceClient = useTRPCClient()
  const client = targetClient({ machineId })
  const key = `pi-lab.copy.${source}.${projectId}.${selected}`
  const [linked, setLinked] = useState(() => localStorage.getItem(key))
  const [open, setOpen] = useState(false)
  const [link, setLink] = useState(false)
  const [path, setPath] = useState("")
  const copy = useQuery({
    queryKey: [key, linked],
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      if (!linked) return null
      const [origin, other, project] = await Promise.all([
        sourceClient.projects.copyOrigin.query({ projectId }),
        client.projects.copyOrigin.query({ projectId: linked }),
        client.projects.get.query({ id: linked }),
      ])
      if (origin !== other || project.archivedAt) return null
      return { projectId: linked, machineId }
    },
  })
  const setup = useMutation({
    mutationFn: async () => {
      const url = await sourceClient.projects.copyOrigin.query({ projectId })
      return link
        ? client.projects.linkCopy.mutate({ path, url })
        : client.projects.clone.mutate({ url, parentDir: path })
    },
    onSuccess: (project) => {
      localStorage.setItem(key, project.id)
      localStorage.setItem(`pi-lab.copy.${selected}.${project.id}.${source}`, projectId)
      setLinked(project.id)
      setOpen(false)
      if (project.id === linked) void copy.refetch()
    },
  })
  const target = copy.data
  if (target && !copy.error && !copy.isFetching)
    return (
      <TargetPicker
        sourceId={projectId}
        key={agentId}
        {...props}
        projectId={target.projectId}
        target={target}
      />
    )
  return (
    <>
      {props.machineField}
      {copy.error && (
        <WindowNotice role="alert" testId="agent-copy-error" message={copy.error.message} />
      )}
      {copy.isFetching ? (
        t("Loading…")
      ) : !open ? (
        <button
          type="button"
          className="rounded bg-amber-100 px-3 py-2 text-amber-900 text-sm in-data-compact:mt-1.5 in-data-compact:px-2 in-data-compact:py-1 in-data-compact:text-xs"
          onClick={() => setOpen(true)}
        >
          {t("Set up project…")}
        </button>
      ) : (
        <fieldset disabled={setup.isPending} className="grid gap-2 text-xs in-data-compact:mt-1.5">
          <label>
            <input type="radio" checked={!link} onChange={() => setLink(false)} />{" "}
            {t("Clone from repo")}
          </label>
          <label>
            <input type="radio" checked={link} onChange={() => setLink(true)} />{" "}
            {t("Link existing folder")}
          </label>
          <label>
            {link ? t("Folder path") : t("Parent folder")}
            <input className={SELECT} value={path} onChange={(e) => setPath(e.target.value)} />
          </label>
          <button
            type="button"
            className={SELECT}
            disabled={!path.trim()}
            onClick={() => setup.mutate()}
          >
            {link ? t("Link folder") : t("Clone")}
          </button>
          {setup.error && (
            <WindowNotice role="alert" testId="agent-setup-error" message={setup.error.message} />
          )}
        </fieldset>
      )}
      {children(() => {}, true, true)}
    </>
  )
}

/** Only mount the destination's picker after the server confirms its agent is ready. */
function TargetPicker(props: StartProps & { target: Target; source: string; sourceId: string }) {
  const { target, agentId, children } = props
  const t = useTranslate()
  const navigate = useNavigate()
  const client = targetClient(target)
  const check = useQuery({
    queryKey: ["agentReadiness", target.machineId, agentId],
    retry: false,
    gcTime: 0,
    queryFn: () =>
      client.setup.agentReadiness.query({
        agentId: z.enum(SETUP_AGENT_IDS).parse(agentId),
      }),
  })
  const launch = useMutation({
    mutationFn: async ({ place, choice }: { place: BuildPlace; choice: LaunchChoice }) => {
      if (target.machineId === props.source) return props.onStart(place, choice)
      if (!props.dialog) return props.onStart(place, { ...choice, target })
      const result = await startOnce((launchId) =>
        client.sessions.start.mutate({
          projectId: target.projectId,
          agentId,
          launchId,
          workspaceMode: place,
          origin: "project",
          ...choice,
        }),
      )
      setPendingTaskSession(target.projectId, {
        kind: "agent",
        sessionId: result.sessionId,
        label: check.data?.label ?? agentId,
        wsKind: result.kind,
        launch: { type: "agent", agentId, workspaceMode: place, choice },
      })
      localStorage.setItem(
        `pi-lab.agentStart.${props.source}.${props.sourceId}.machine`,
        target.machineId ?? "local",
      )
      await navigate(projectRoute(target.machineId, target.projectId))
    },
  })
  const status = check.data
  if (!status?.ready || check.error || check.isFetching)
    return (
      <>
        {props.machineField}
        {check.isFetching ? (
          t("Loading…")
        ) : (
          <div className="grid gap-2 text-sm in-data-compact:mt-1.5 in-data-compact:text-xs">
            {status && (
              <>
                {!status.installed && (
                  <>
                    <strong>
                      {t("Install")} {status.label}
                    </strong>
                    <code className="break-all">{status.install}</code>
                  </>
                )}
                <strong>
                  {t("Sign in")} · {status.label}
                </strong>
                <code>{status.login}</code>
                {agentId === "pi" && t("Run /login, then exit Pi to check your login.")}
                {status.message}
              </>
            )}
            {check.error && (
              <WindowNotice role="alert" testId="agent-check-error" message={check.error.message} />
            )}
            <button type="button" className={SELECT} onClick={() => void check.refetch()}>
              {t("Check again")}
            </button>
          </div>
        )}
        {children(() => {}, true, true)}
      </>
    )
  return (
    <>
      <PickerFields
        {...props}
        gitAvailable={target.machineId !== props.source || props.gitAvailable}
        onStart={(place, choice) => launch.mutateAsync({ place, choice })}
      >
        {(start, disabled) => children(start, disabled || launch.isPending, true)}
      </PickerFields>
      {launch.error && (
        <WindowNotice role="alert" testId="agent-launch-error" message={launch.error.message} />
      )}
    </>
  )
}

/** The New session dialog marks itself `data-compact`: its fields are smaller than elsewhere. */
const SELECT =
  "h-8 w-full min-w-0 rounded-md border border-border bg-background px-2 text-sm in-data-compact:h-7 in-data-compact:truncate in-data-compact:px-1.5 in-data-compact:text-xs"
/** Settings puts each label beside its input. The compact dialog has room only for one above the other. */
const MACHINE_FORM =
  "in-data-compact:[&>div>div]:flex-wrap in-data-compact:[&>div>div]:gap-1 in-data-compact:[&>div>div]:px-0 in-data-compact:[&>div>div]:py-1 in-data-compact:[&_input]:w-full in-data-compact:[&_input]:text-xs"
/** Never carry elevated permissions into another session, including old implicit full access. */
export function rememberedChoice(choice: Partial<LaunchChoice>): Partial<LaunchChoice> {
  const { permissionMode, sandbox, approvalPolicy, ...rest } = choice
  if (permissionMode && ["plan", "manual", "sandbox", "dontAsk"].includes(permissionMode))
    return { ...rest, permissionMode }
  if (
    permissionMode === "default" &&
    sandbox &&
    sandbox !== "danger-full-access" &&
    approvalPolicy === "on-request"
  )
    return {
      ...rest,
      sandbox,
      approvalPolicy,
      ...(sandbox === "read-only" ? { permissionMode } : {}),
    }
  return rest
}

/** Pick launch settings for one project. Only a successful start updates the defaults. */
function PickerFields({
  terminalHandoff,
  machineField,
  target,
  projectId,
  agentId,
  autonomous,
  dialog,
  gitAvailable,
  onStarted,
  onStart,
  onModelChange,
  children,
}: StartProps & { target: Target | null; terminalHandoff?: boolean }) {
  const t = useTranslate()
  const id = useId()
  const sourceClient = useTRPCClient()
  const scope = useMachineScope()
  const machineId = (target ? target.machineId : scope?.machineId) ?? "local"
  const shared = `pi-lab.agentDefaults.${machineId}`
  const prefix = `pi-lab.agentStart.${machineId}.${projectId}`
  const [place, setPlace] = useState<BuildPlace | null>(
    () => (localStorage.getItem(prefix) ?? localStorage.getItem(shared)) as BuildPlace | null,
  )
  const options = useQuery({
    queryKey: ["startOptions", machineId, projectId, agentId],
    gcTime: 0,
    enabled: !!agentId,
    queryFn: () =>
      (target ? targetClient(target) : sourceClient).agents.startOptions.query({
        projectId,
        agentId,
      }),
  })
  const data = options.data
  const git = gitAvailable && (data?.gitAvailable ?? true)
  const workspace = autonomous
    ? "worktree"
    : git
      ? (place ?? data?.workspaceMode ?? "main")
      : "main"
  const [selectedMode, selectMode] = useState<"terminal" | "chat" | null>(null)
  const canChoose = dialog && !terminalHandoff && !!data?.chatModes
  const sessionMode = canChoose
    ? (selectedMode ?? (data.structuredModes ? "chat" : "terminal"))
    : undefined
  const structured =
    terminalHandoff || sessionMode === "terminal"
      ? undefined
      : sessionMode === "chat"
        ? data?.chatModes
        : data?.structuredModes
  const modes = structured
    ? MODES[agentId]?.filter(
        (mode) =>
          structured.includes(mode) ||
          (mode === "full" && agentId !== "gemini") ||
          (mode === "manual" && structured.includes("default")) ||
          (agentId === "codex" && (mode === "workspace-write" || mode === "read-only")),
      )
    : MODES[agentId]
  const cache = useQueryClient()
  const trpc = useTRPC()
  // Remember the two launch paths separately so terminal bypass flags cannot carry over.
  const suffix = `.${agentId}${structured ? ".structured" : ""}`
  const key = `${prefix}${suffix}`
  const defaultsKey = `${shared}${suffix}`
  const savedDraft = useMemo<Partial<LaunchChoice>>(
    () => ({
      ...launchChoiceSchema
        .pick({ model: true, effort: true })
        .partial()
        .parse(JSON.parse(localStorage.getItem(defaultsKey) ?? "{}")),
      ...rememberedChoice(JSON.parse(localStorage.getItem(key) ?? "{}")),
      branch: localStorage.getItem(`${prefix}.branch`),
    }),
    [key, prefix, defaultsKey],
  )
  const [changes, setDraft] = useState<Partial<LaunchChoice>>({})
  const [enterModelId, setEnterModelId] = useState(false)
  const draft = { ...savedDraft, ...changes }
  const selectedModel =
    draft.model === undefined || (structured && changes.model === undefined && !draft.model)
      ? (data?.model ?? (structured ? data?.suggestedChatModel : null) ?? null)
      : draft.model
  const model = selectedModel ?? data?.model
  const modelPermission = data?.modelPermissions?.[model ?? ""]
  // Servers with configurable terminal arguments may report an explicit --yolo.
  const terminalBypass =
    !structured &&
    agentId === "codex" &&
    data &&
    "terminalBypass" in data &&
    data.terminalBypass === true
  const legacy =
    savedDraft.model === selectedModel
      ? (savedDraft.sandbox ?? savedDraft.permissionMode)
      : undefined
  const saved =
    changes.permissionMode ??
    modelPermission ??
    legacy ??
    data?.permissionMode ??
    (terminalBypass ? "full" : undefined)
  const preferred = preferredPermission(agentId, saved)
  const mode = modes?.includes(preferred) ? preferred : preferredPermission(agentId, "default")
  const listed = data?.models ?? []
  // Saved models stay in the list after the agent stops listing them.
  const savedModels = [savedDraft.model, data?.model].flatMap((id) => (id ? [id] : []))
  const models = groupModels(
    [...new Set([...listed, ...savedModels])].map((id) => ({
      id,
      label: data?.modelLabels?.[id] ?? id,
    })),
  )
  const group =
    findModel(models, model ?? "") ?? groupModels(model ? [{ id: model, label: model }] : [])[0]
  const efforts = group?.efforts ?? []
  // Some models are listed once per effort. Their id sets it, also in Chat.
  const modelEffort = efforts.find(({ id }) => id === model)?.level
  const hideEffort =
    !modelEffort && (data?.effortSupported === false || (structured && !isPiAgent(agentId)))
  const levels = modelEffort
    ? efforts.map(({ level }) => level)
    : hideEffort
      ? []
      : (AGENT_EFFORT_LEVELS[agentId] ?? [])
  // Older PI Lab servers accept these choices through their original fields.
  const oldServer = data && !("modelPermissions" in data)
  const oldSandbox =
    oldServer && agentId === "codex" && (mode === "workspace-write" || mode === "read-only")
  const oldManual = oldServer && structured && mode === "manual"
  const choice: LaunchChoice = {
    ...(sessionMode ? { sessionMode } : {}),
    model: selectedModel,
    effort:
      hideEffort || modelEffort
        ? null
        : draft.effort === undefined
          ? (data?.effort ?? null)
          : draft.effort,
    permissionMode: oldSandbox || oldManual ? "default" : mode,
    sandbox: oldSandbox ? mode : null,
    approvalPolicy: oldSandbox ? "on-request" : null,
    branch: git ? (draft.branch ?? null) : null,
  }
  const modelId = `${id}-model`
  const customOption = `${id}-custom`
  useLayoutEffect(() => {
    if (model !== undefined) onModelChange?.(model)
  }, [model, onModelChange])
  const patch = (changes: Partial<LaunchChoice>) =>
    setDraft((prev) => ({
      ...prev,
      ...changes,
      ...("model" in changes && { permissionMode: undefined }),
    }))
  const missing = !!choice.branch && !!data && !data.branches.includes(choice.branch)
  const start = () => {
    const changed = changes.permissionMode !== undefined && !oldServer
    void onStart(workspace, changed ? { ...choice, rememberPermission: true } : choice).then(
      () => {
        onStarted?.(choice.sessionMode)
        if (changed) void cache.invalidateQueries({ queryKey: trpc.settings.get.queryKey() })
        const { branch, model, effort } = choice
        // Keep pre-upgrade project choices local until the user changes them.
        const local = legacy && !changed && !modelPermission ? savedDraft : {}
        localStorage.setItem(key, JSON.stringify({ ...local, model, effort, branch: undefined }))
        if (branch) localStorage.setItem(`${prefix}.branch`, branch)
        else localStorage.removeItem(`${prefix}.branch`)
        if (!autonomous) localStorage.setItem(prefix, workspace)
      },
      () => {
        /* The caller reports the launch error. */
      },
    )
  }
  return (
    <>
      <div className="grid grid-cols-2 gap-2 text-xs in-data-compact:gap-2.5 in-data-compact:text-[11px]">
        {machineField && (
          <div className={sessionMode ? "min-w-0" : "col-span-2"}>{machineField}</div>
        )}
        {sessionMode && (
          <LaunchToggle
            title={t("Session mode")}
            selected={sessionMode}
            options={[
              { value: "terminal", label: t("Terminal") },
              { value: "chat", label: t("Chat") },
            ]}
            onSelect={(value) => {
              setDraft({})
              setEnterModelId(false)
              selectMode(value)
            }}
          />
        )}
        {modes ? (
          <>
            <div className={levels.length ? "min-w-0" : "col-span-2"}>
              <label htmlFor={modelId}>{t("Model")}</label>
              <select
                id={modelId}
                data-testid="start-model"
                className={SELECT}
                value={enterModelId ? customOption : choice.model ? group?.id : ""}
                onChange={(e) => {
                  const custom = e.target.value === customOption
                  setEnterModelId(custom)
                  if (custom) return
                  const next = findModel(models, e.target.value)
                  patch({ model: next ? modelAtEffort(next, modelEffort ?? choice.effort) : null })
                }}
              >
                <option value="">{t("Settings default")}</option>
                {models.map(({ id, label }) => (
                  <option key={id} value={id}>
                    {modelLabel(label)}
                  </option>
                ))}
                <option value={customOption}>{t("Custom")}</option>
              </select>
              {enterModelId && (
                <input
                  data-testid="start-custom-model"
                  aria-label={t("Custom")}
                  placeholder={t("Settings default")}
                  className={SELECT}
                  value={choice.model ?? ""}
                  onChange={(e) => patch({ model: e.target.value.trim() || null })}
                />
              )}
            </div>
            {levels.length ? (
              <label>
                {t("Reasoning effort")}
                <select
                  data-testid="start-effort"
                  aria-label={t("Reasoning effort")}
                  className={SELECT}
                  value={modelEffort ?? choice.effort ?? ""}
                  onChange={(e) => {
                    const effort = e.target.value || null
                    // The model stays the same, so keep the permission chosen for it.
                    if (group && modelEffort)
                      setDraft((prev) => ({ ...prev, model: modelAtEffort(group, effort) }))
                    else patch({ effort })
                  }}
                >
                  {!modelEffort && <option value="">{t("Settings default")}</option>}
                  {levels.map((level) => (
                    <option key={level}>{level}</option>
                  ))}
                </select>
              </label>
            ) : null}
            {modes.length > 1 && (
              <label className="min-w-0">
                {t("Permission mode")}
                <select
                  data-testid="start-permission"
                  className={SELECT}
                  value={mode}
                  onChange={(e) => patch({ permissionMode: e.target.value })}
                >
                  <PermissionOptions agentId={agentId} modes={modes} />
                </select>
              </label>
            )}
          </>
        ) : null}
        {!autonomous ? (
          <LaunchToggle
            title={t("Where the agent works")}
            fullWidth={!dialog || !modes}
            selected={workspace}
            options={[
              { value: "main", label: t(dialog ? "Main" : "Main checkout") },
              {
                value: "worktree",
                label: t(dialog ? "Worktree" : "New git worktree"),
                disabled: !git,
              },
            ]}
            onSelect={setPlace}
          />
        ) : null}
        {modes && data && (data.modelsError || !listed.length) && (
          <p className="col-span-2 text-muted-foreground" title={data.modelsError ?? undefined}>
            {t("Could not read this agent's model list. Choose Custom for other models.")}
          </p>
        )}
        {agentId === "pi" && (
          <p className="col-span-2 text-muted-foreground">
            {t("Pi handles tool permissions. It may run commands without asking.")}
          </p>
        )}
        {!oldServer && changes.permissionMode !== undefined && (
          <p className="col-span-2 text-muted-foreground">
            {t("Starting saves this permission for this model across projects.")}
          </p>
        )}
        {git && data ? (
          <label className="col-span-2">
            {t(workspace === "main" ? "Branch to check out" : "Start worktree from")}
            <select
              data-testid="start-branch"
              className={SELECT}
              value={choice.branch === data.currentBranch ? "" : (choice.branch ?? "")}
              onChange={(e) => patch({ branch: e.target.value || null })}
            >
              <option value="">
                {t("Current branch")} {data.currentBranch}
              </option>
              {missing ? (
                <option disabled value={choice.branch ?? ""}>
                  {choice.branch} ({t("Unavailable")})
                </option>
              ) : null}
              {data.branches
                .filter((branch) => branch !== data.currentBranch)
                .map((branch) => (
                  <option key={branch}>{branch}</option>
                ))}
            </select>
          </label>
        ) : null}
        {options.isLoading ? (
          <p className="col-span-2 text-muted-foreground">{t("Loading…")}</p>
        ) : null}
        {options.error ? (
          <WindowNotice role="alert" testId="agent-options-error" message={options.error.message} />
        ) : null}
      </div>
      {children(start, !data || !!options.error || missing || (autonomous && !git))}
    </>
  )
}

/** A titled choice between two launch options. */
function LaunchToggle<const T extends string>({
  title,
  fullWidth,
  selected,
  options,
  onSelect,
}: {
  title: string
  fullWidth?: boolean
  selected: T
  options: { value: T; label: string; disabled?: boolean }[]
  onSelect: (value: T) => void
}) {
  return (
    <fieldset className={fullWidth ? "col-span-2 min-w-0" : "min-w-0"}>
      <legend>{title}</legend>
      <SegmentedToggle
        testIdPrefix="start"
        selected={selected}
        options={options}
        onSelect={onSelect}
      />
    </fieldset>
  )
}
