import { Button, cn } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { TRPCClientError } from "@trpc/client"
import { Loader2 } from "lucide-react"
import { useState } from "react"
import type { InstallProgress } from "../../../../../main/machines/machineConnections"
import type { LocalServerMode } from "../../../../../main/machines/machineStore"
import { SERVER_UPDATE_CAPABILITY } from "../../../../../shared/clientApi"
import { useTranslate } from "../../../../i18n/language"
import { localServerOff } from "../../../../machines/localServer"
import { CONNECTION_DOTS, CONNECTION_LABELS } from "../../../../machines/MachineControls"
import {
  DEVICE_SETTINGS_QUERY_KEY,
  forgetCachedProjects,
  MACHINES_QUERY_KEY,
  MACHINES_REFRESH_MS,
  MachineScope,
  type MachineSummary,
  showMachineUi,
  useDeviceClient,
  useDeviceMachineSettings,
  useMachineState,
  useMachines,
} from "../../../../machines/machines"
import { WindowNotice } from "../../../../notifications/WindowNotice"
import { desktopIpc } from "../../../../trpc/client"
import { useTRPC } from "../../../../trpc/react"
import { useServerCapability } from "../../../../trpc/serverCapabilities"
import { LookMark } from "../../../../visualLook/LookMark"
import { SelectField, SettingsSection, TextField, ToggleField } from "./SettingsControls"

/** How often the Add machine form reads the step of the running add. */
const ADD_PROGRESS_REFRESH_MS = 300

/**
 * Settings > Machines: the remote machines this app connects to (add over
 * SSH, remove), and the devices allowed on this Mac's own server (revoke).
 */
export function MachinesSection() {
  const t = useTranslate()
  const machines = useMachines(MACHINES_REFRESH_MS)
  const settings = useDeviceMachineSettings()
  const [notice, setNotice] = useState<string | null>(null)
  // While multi-machine is off the section shows only the toggle and Local server.
  const multiMachine = settings?.multiMachine === true
  return (
    <div className="flex flex-col gap-8">
      <SettingsSection
        testId="settings-section-machines"
        title="Machines"
        description="Other computers whose PI Lab server this app connects to over SSH."
      >
        {settings === null || machines === null ? null : (
          <MultiMachineField on={multiMachine} locked={machines.length > 0} />
        )}
        {machines === null || !multiMachine ? null : machines.length === 0 ? (
          <p
            data-testid="settings-machines-empty"
            className="px-4 py-3 text-muted-foreground text-sm"
          >
            {t("No machines yet.")}
          </p>
        ) : (
          machines.map((machine) => (
            <MachineRow
              key={machine.machineId}
              machine={machine}
              onRemoved={(revoked) =>
                setNotice(
                  revoked
                    ? null
                    : `${machine.name}: ${t("could not be reached, so its token is still valid there. Revoke it in Settings > Machines on that machine.")}`,
                )
              }
            />
          ))
        )}
        {notice ? (
          <WindowNotice role="alert" testId="settings-machine-notice" message={notice} />
        ) : null}
        <LocalServerFields machines={machines ?? []} />
        {multiMachine ? (
          <>
            <BehindPolicyField />
            <AddMachineForm initialHost="" />
          </>
        ) : null}
      </SettingsSection>
      {localServerOff() || !multiMachine ? null : <ThisMacDevices />}
    </div>
  )
}

/**
 * The multi-machine toggle. Adding a machine turns it on, and it stays on
 * (locked) while any machine is added; Electron main refuses Off then too.
 */
function MultiMachineField({ on, locked }: { on: boolean; locked: boolean }) {
  const queryClient = useQueryClient()
  const save = useMutation({
    mutationFn: (next: boolean) =>
      desktopIpc().desktop.machines.setMultiMachine.mutate({ on: next }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: DEVICE_SETTINGS_QUERY_KEY }),
  })
  return (
    <>
      <ToggleField
        testId="settings-multi-machine"
        label="Support remote machines"
        description={
          locked
            ? "On while a machine is added. Remove all machines to turn it off."
            : "Run persistent projects on remote machines over SSH"
        }
        checked={on || locked}
        disabled={locked || save.isPending}
        onChange={(next) => save.mutate(next)}
      />
      {save.error ? (
        <WindowNotice
          key={save.submittedAt}
          role="alert"
          testId="settings-multi-machine-error"
          message={save.error.message}
        />
      ) : null}
    </>
  )
}

/**
 * "Local server" (this Mac's own server) and, once a machine is added, the
 * default machine New project is preset to. With the local server off the
 * default cannot be this Mac (Electron main refuses it).
 */
function LocalServerFields({ machines }: { machines: MachineSummary[] }) {
  const queryClient = useQueryClient()
  const settings = useDeviceMachineSettings()
  const onSettled = () =>
    void queryClient.invalidateQueries({ queryKey: DEVICE_SETTINGS_QUERY_KEY })
  const saveMode = useMutation({
    mutationFn: (mode: LocalServerMode) =>
      desktopIpc().desktop.machines.setLocalServer.mutate({ mode }),
    onSettled,
  })
  const saveDefault = useMutation({
    mutationFn: (machineId: string | null) =>
      desktopIpc().desktop.machines.setDefaultMachine.mutate({ machineId }),
    onSettled,
  })
  if (settings === null) return null
  return (
    <>
      <SelectField
        testId="settings-local-server"
        label="Local server"
        description="This Mac's own PI Lab server. Always keeps it running after you quit; Only while PI Lab is open stops it when you quit; Off uses only the added machines. Off, and back from Off, apply the next time PI Lab starts."
        value={settings.localServer}
        options={[
          { value: "always", label: "Always" },
          { value: "while-open", label: "Only while PI Lab is open" },
          { value: "off", label: "Off (client only)" },
        ]}
        onChange={(next) => {
          if (next === "always" || next === "while-open" || next === "off") saveMode.mutate(next)
        }}
      />
      {saveMode.error ? (
        <WindowNotice
          key={saveMode.submittedAt}
          role="alert"
          testId="settings-local-server-error"
          message={saveMode.error.message}
        />
      ) : null}
      {showMachineUi(machines) ? (
        <SelectField
          testId="settings-default-machine"
          label="Default machine"
          description="Where New project creates a project unless you choose another machine."
          value={settings.defaultMachine ?? "local"}
          options={[
            ...(settings.localServer === "off" ? [] : [{ value: "local", label: "This Mac" }]),
            ...machines.map((machine) => ({ value: machine.machineId, label: machine.name })),
          ]}
          onChange={(next) => saveDefault.mutate(next === "local" ? null : next)}
        />
      ) : null}
      {saveDefault.error ? (
        <WindowNotice
          key={saveDefault.submittedAt}
          role="alert"
          testId="settings-default-machine-error"
          message={saveDefault.error.message}
        />
      ) : null}
    </>
  )
}

const BEHIND_POLICY_KEY = ["desktop", "machines", "behindPolicy"] as const

/** "When a machine is behind this app": what this app does with a machine older than its server bundle. */
function BehindPolicyField() {
  const queryClient = useQueryClient()
  const policy = useQuery({
    queryKey: BEHIND_POLICY_KEY,
    queryFn: () => desktopIpc().desktop.machines.behindPolicy.query(),
  })
  const save = useMutation({
    mutationFn: (next: "auto" | "ask" | "never") =>
      desktopIpc().desktop.machines.setBehindPolicy.mutate({ policy: next }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: BEHIND_POLICY_KEY })
      void queryClient.invalidateQueries({ queryKey: MACHINES_QUERY_KEY })
    },
  })
  if (policy.isError)
    return (
      <WindowNotice role="alert" testId="settings-policy-error" message={policy.error.message} />
    )
  if (policy.data === undefined) return null
  return (
    <>
      <SelectField
        testId="settings-machines-behind-policy"
        label="When a machine is behind this app"
        value={policy.data}
        options={[
          { value: "auto", label: "Update automatically" },
          { value: "ask", label: "Ask me" },
          { value: "never", label: "Never" },
        ]}
        onChange={(next) => {
          if (next === "auto" || next === "ask" || next === "never") save.mutate(next)
        }}
      />
      {save.error ? (
        <WindowNotice
          key={save.submittedAt}
          role="alert"
          testId="settings-behind-policy-error"
          message={save.error.message}
        />
      ) : null}
    </>
  )
}

/** "Update machines automatically" on one machine's server; only a server that updates itself shows it. */
function MachineAutoUpdate() {
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const canUpdate = useServerCapability(SERVER_UPDATE_CAPABILITY)
  const settings = useQuery({
    ...trpc.server.updates.settings.queryOptions(),
    enabled: canUpdate,
  })
  const save = useMutation(
    trpc.server.updates.setAutoUpdate.mutationOptions({
      onSuccess: () =>
        void queryClient.invalidateQueries({ queryKey: trpc.server.updates.settings.queryKey() }),
    }),
  )
  if (!canUpdate || settings.data === undefined) return null
  return (
    <>
      <ToggleField
        testId="settings-machine-auto-update"
        label="Update machines automatically"
        checked={settings.data.autoUpdate}
        disabled={save.isPending}
        onChange={(next) => save.mutate({ autoUpdate: next })}
      />
      {save.error ? (
        <WindowNotice
          key={save.submittedAt}
          role="alert"
          testId="settings-auto-update-error"
          message={save.error.message}
        />
      ) : null}
    </>
  )
}

function MachineRow({
  machine,
  onRemoved,
}: {
  machine: MachineSummary
  onRemoved: (revoked: boolean) => void
}) {
  return (
    <div data-testid="settings-machine-block" data-machine-id={machine.machineId}>
      <MachineHeader machine={machine} onRemoved={onRemoved} />
      {machine.startAtBootCommand ? <BootWarning command={machine.startAtBootCommand} /> : null}
      <MachineScope machineId={machine.machineId}>
        <MachineAutoUpdate />
      </MachineScope>
    </div>
  )
}

/** A Linux machine that ends the server at logout, with the command that changes it. */
function BootWarning({ command }: { command: string }) {
  const t = useTranslate()
  return (
    <div
      data-testid="settings-machine-boot-warning"
      className="flex flex-col gap-1 px-4 pb-3 text-muted-foreground text-xs"
    >
      <span>
        {t(
          "The PI Lab server on this machine stops when you log out there, and does not start after a restart. To change that, run this command on the machine once, then reconnect:",
        )}
      </span>
      <code className="select-text break-all font-mono text-foreground">{command}</code>
    </div>
  )
}

function MachineHeader({
  machine,
  onRemoved,
}: {
  machine: MachineSummary
  onRemoved: (revoked: boolean) => void
}) {
  const t = useTranslate()
  const queryClient = useQueryClient()
  const state = useMachineState(machine.machineId)
  const update = useMutation({
    mutationFn: () => desktopIpc().desktop.machines.update.mutate({ machineId: machine.machineId }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: MACHINES_QUERY_KEY }),
  })
  const remove = useMutation({
    mutationFn: () => desktopIpc().desktop.machines.remove.mutate({ machineId: machine.machineId }),
    onSuccess: (result) => {
      onRemoved(result.revoked)
      forgetCachedProjects(machine.machineId)
      void queryClient.invalidateQueries({ queryKey: MACHINES_QUERY_KEY })
      void queryClient.invalidateQueries({ queryKey: DEVICE_SETTINGS_QUERY_KEY })
    },
  })
  return (
    <div
      data-testid="settings-machine"
      data-machine-id={machine.machineId}
      data-state={state}
      className="flex items-center justify-between gap-4 px-4 py-3"
    >
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-foreground text-sm">{machine.name}</span>
        <span className="inline-flex items-center gap-1.5 text-muted-foreground text-xs">
          <span
            className={cn("size-1.5 shrink-0 rounded-full", CONNECTION_DOTS[state])}
            aria-hidden
          />
          <span data-testid="settings-machine-state">{`${machine.sshHost} · ${t(CONNECTION_LABELS[state])}`}</span>
        </span>
        {machine.error && state !== "connected" ? (
          <span className="text-destructive text-xs">{machine.error}</span>
        ) : null}
        {(machine.updateError ?? update.error?.message) && !machine.updating ? (
          <WindowNotice
            role="alert"
            key={update.submittedAt}
            testId="settings-machine-update-error"
            message={machine.updateError ?? update.error?.message ?? ""}
          />
        ) : null}
        {remove.error ? (
          <WindowNotice
            key={remove.submittedAt}
            role="alert"
            testId="settings-machine-remove-error"
            message={remove.error.message}
          />
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {machine.updating ? (
          <span data-testid="settings-machine-updating">
            {machine.updateProgress ? (
              <InstallProgressText progress={machine.updateProgress} />
            ) : (
              <span className="text-muted-foreground text-xs">{t("Updating…")}</span>
            )}
          </span>
        ) : machine.updateAvailable ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="settings-machine-update"
            disabled={update.isPending}
            onClick={() => update.mutate()}
          >
            {t("Update")}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="settings-machine-remove"
          data-feature-label={t("Remove")}
          data-feature-help={t(
            "Forget this machine. Its token is revoked on the machine when it can be reached.",
          )}
          disabled={remove.isPending}
          onClick={() => remove.mutate()}
        >
          {t("Remove")}
        </Button>
      </div>
    </div>
  )
}

const STEP_LABELS: Record<InstallProgress["step"], string> = {
  connecting: "Connecting…",
  downloading: "Downloading server",
  copying: "Copying server",
  installing: "Installing server…",
  enrolling: "Starting and enrolling…",
}

/** Megabytes with one decimal, for the download or copy of the server bundle. */
function megabytes(bytes: number): string {
  return (bytes / 1_000_000).toFixed(1)
}

/** A spinner and the step of an add or update, with the megabytes downloaded or copied so far. */
function InstallProgressText({ progress }: { progress: InstallProgress }) {
  const t = useTranslate()
  const label =
    progress.totalBytes > 0
      ? `${t(STEP_LABELS[progress.step])} ${megabytes(progress.sentBytes)} / ${megabytes(progress.totalBytes)} MB`
      : t(STEP_LABELS[progress.step])
  return (
    <span
      data-testid="settings-install-progress"
      data-step={progress.step}
      className="inline-flex items-center gap-1.5 text-muted-foreground text-xs"
    >
      <LookMark kind="busy" className="size-3">
        <Loader2 className="size-3 animate-spin" aria-hidden />
      </LookMark>
      {label}
    </span>
  )
}

const ADD_PROGRESS_KEY = ["desktop", "machines", "addProgress"] as const

export function AddMachineForm({
  initialHost,
  onAdded,
}: {
  initialHost: string
  onAdded?: (machine: MachineSummary) => void
}) {
  const t = useTranslate()
  const queryClient = useQueryClient()
  const [sshHost, setSshHost] = useState(initialHost)
  const [name, setName] = useState(initialHost)
  const hosts = useQuery({
    queryKey: ["desktop", "machines", "sshHosts"],
    queryFn: () => desktopIpc().desktop.machines.sshHosts.query(),
  })
  const add = useMutation({
    mutationFn: (installOnLoginNode: boolean) =>
      desktopIpc().desktop.machines.add.mutate({ sshHost, name, installOnLoginNode }),
    // A new add starts without the last step of the previous one.
    onMutate: () => queryClient.setQueryData(ADD_PROGRESS_KEY, null),
    onSuccess: (result) => {
      if (result.kind === "login-node") return
      onAdded?.(result.machine)
      void queryClient.invalidateQueries({ queryKey: DEVICE_SETTINGS_QUERY_KEY })
      setSshHost("")
      setName("")
      void queryClient.invalidateQueries({ queryKey: MACHINES_QUERY_KEY })
    },
  })
  const progress = useQuery({
    queryKey: ADD_PROGRESS_KEY,
    queryFn: () => desktopIpc().desktop.machines.addProgress.query(),
    enabled: add.isPending,
    refetchInterval: ADD_PROGRESS_REFRESH_MS,
  })
  // The suggestions are optional: when they cannot be read the field offers none and says why.
  const known = hosts.data ?? []
  // The answer about a login node is for the host it was asked for.
  // Choosing a Host from ~/.ssh/config fills an empty Name (or the one it filled before) with it.
  const chooseHost = (next: string) => {
    if (known.includes(next) && (name === "" || known.includes(name))) setName(next)
    add.reset()
    setSshHost(next)
  }
  return (
    <div data-testid="settings-add-machine" className="flex flex-col">
      <TextField
        testId="settings-add-machine-host"
        label="SSH host"
        description="A host name, user@host, or a Host from ~/.ssh/config. If no PI Lab server runs there, PI Lab installs one."
        value={sshHost}
        placeholder="lab-server"
        suggestions={known}
        disabled={add.isPending}
        onChange={chooseHost}
      />
      {hosts.error ? (
        <WindowNotice
          role="alert"
          testId="settings-add-machine-hosts-error"
          message={`${t("Could not read ~/.ssh/config")}: ${hosts.error.message}`}
        />
      ) : null}
      <TextField
        testId="settings-add-machine-name"
        label="Name"
        description="How this machine is shown in PI Lab."
        value={name}
        placeholder="Lab server"
        disabled={add.isPending}
        onChange={setName}
      />
      {add.data?.kind === "login-node" ? (
        <LoginNodeChoice
          key={add.submittedAt}
          host={sshHost.trim()}
          name={name.trim()}
          unsupported={add.data.unsupported}
          onInstall={() => add.mutate(true)}
        />
      ) : null}
      <div className="flex items-center justify-end gap-3 px-4 py-3">
        {add.isPending ? (
          <InstallProgressText
            progress={progress.data ?? { step: "connecting", sentBytes: 0, totalBytes: 0 }}
          />
        ) : null}
        {add.error ? (
          <WindowNotice
            key={add.submittedAt}
            role="alert"
            testId="settings-add-machine-error"
            message={add.error.message}
          />
        ) : null}
        <Button
          type="button"
          size="sm"
          data-testid="settings-add-machine-submit"
          disabled={add.isPending || sshHost.trim() === "" || name.trim() === ""}
          onClick={() => add.mutate(false)}
        >
          {add.isPending ? t("Adding…") : t("Add machine")}
        </Button>
      </div>
    </div>
  )
}

/**
 * Add machine found Slurm, so nothing was installed: use the login node for
 * experiments only (it goes to the Cluster page), or install the server anyway.
 */
function LoginNodeChoice({
  host,
  name,
  unsupported,
  onInstall,
}: {
  host: string
  name: string
  /** Why the server cannot run there, so installing is not offered; null when it can. */
  unsupported: string | null
  onInstall: () => void
}) {
  const t = useTranslate()
  const client = useDeviceClient()
  const localOff = localServerOff()
  const experimentsOnly = useMutation({
    mutationFn: () =>
      client.science.cluster.addMachine
        .mutate({ host, label: name })
        .then(() => undefined)
        .catch((error: unknown) => {
          // Already on the Cluster page, for example imported from ~/.ssh/config.
          if (error instanceof TRPCClientError && error.data?.code === "CONFLICT") return
          throw error
        }),
  })
  if (experimentsOnly.isSuccess) {
    return (
      <p
        data-testid="settings-login-node-added"
        className="px-4 py-3 text-muted-foreground text-sm"
      >
        {`${host}: ${t("it is on the Cluster page now, for experiments. PI Lab installed nothing on it.")}`}
      </p>
    )
  }
  return (
    <div data-testid="settings-login-node" className="flex flex-col gap-2 px-4 py-3 text-sm">
      <span className="font-medium text-foreground">
        {`${host}: ${t("this looks like the login node of a cluster")}`}
      </span>
      <span className="text-muted-foreground">
        {t(
          "Clusters typically do not allow programs that keep running on a login node, so it should not host projects. Use it for experiments instead: PI Lab and the project stay on this computer, and your agents run the experiments there over SSH. While this computer is shut down, you cannot control the session from your phone.",
        )}
      </span>
      {unsupported === null ? null : (
        <span className="text-muted-foreground">
          {`${t("The PI Lab server cannot be installed there:")} ${unsupported}.`}
        </span>
      )}
      {localOff ? (
        <span className="text-muted-foreground">
          {t(
            "To use this machine for experiments only, turn on Local server in Settings > Machines and restart PI Lab.",
          )}
        </span>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          data-testid="settings-login-node-experiments"
          disabled={localOff || experimentsOnly.isPending}
          onClick={() => experimentsOnly.mutate()}
        >
          {t("Use it for experiments only")}
        </Button>
        {unsupported === null ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="settings-login-node-install"
            disabled={experimentsOnly.isPending}
            onClick={onInstall}
          >
            {t("Install anyway")}
          </Button>
        ) : null}
      </div>
      {experimentsOnly.error ? (
        <WindowNotice
          key={experimentsOnly.submittedAt}
          role="alert"
          testId="settings-login-node-error"
          message={experimentsOnly.error.message}
        />
      ) : null}
    </div>
  )
}

/** The devices allowed on this Mac's own server, with Revoke for the remote ones. */
function ThisMacDevices() {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const devices = useQuery(trpc.server.devices.list.queryOptions())
  const revoke = useMutation(
    trpc.server.devices.revoke.mutationOptions({
      onSuccess: () =>
        void queryClient.invalidateQueries({ queryKey: trpc.server.devices.list.queryKey() }),
    }),
  )
  return (
    <SettingsSection
      testId="settings-section-devices"
      title="Devices on this Mac"
      description="Other computers allowed to connect to this Mac's PI Lab server."
    >
      {devices.isError ? (
        <WindowNotice
          role="alert"
          testId="settings-devices-error"
          message={devices.error.message}
        />
      ) : null}
      {(devices.data ?? []).map((device) => (
        <div
          key={device.id}
          data-testid="settings-device"
          data-device-id={device.id}
          data-revoked={device.revokedAt !== null}
          className="flex items-center justify-between gap-4 px-4 py-3"
        >
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-foreground text-sm">
              {device.local ? t("This Mac") : device.name}
            </span>
            <span className="text-muted-foreground text-xs">
              {device.revokedAt !== null
                ? t("Revoked")
                : `${t("Added")} ${new Date(device.createdAt).toLocaleDateString()}`}
            </span>
          </div>
          {device.local || device.revokedAt !== null ? null : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="settings-device-revoke"
              disabled={revoke.isPending}
              onClick={() => revoke.mutate({ id: device.id })}
            >
              {t("Revoke")}
            </Button>
          )}
        </div>
      ))}
      {revoke.error ? (
        <WindowNotice
          key={revoke.submittedAt}
          role="alert"
          testId="settings-revoke-error"
          message={revoke.error.message}
        />
      ) : null}
    </SettingsSection>
  )
}
