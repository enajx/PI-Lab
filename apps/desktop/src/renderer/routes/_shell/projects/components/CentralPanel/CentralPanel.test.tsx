import type { EditorSettings } from "@pi-lab/local-db/editor-settings"
import { DEFAULT_TASK_PRIORITY_FORMAT } from "@pi-lab/local-db/editor-settings"
import { BUILTIN_AGENTS } from "@pi-lab/shared/agents/catalog"
import { QueryClient } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { useEffect, useState } from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { CloseTabRequest } from "../../../../../../shared/closeTab"
import { useTranslate } from "../../../../../i18n/language"
import { AppProviders } from "../../../../../providers/AppProviders"
import { installCloseTabResponder } from "../../../../../shortcuts/closeTab"
import { createFakeTrpcClient, type FakeHandlers } from "../../../../../test/fakeTrpcClient"
import { FilesPanel } from "../RightSidebar/components/FilesPanel"

/**
 * Integration test for the project view's central panel (plan "Settings panel,
 * project-view rework") — the real shipping editor surface. Covers the panel
 * itself (launcher, opening files/terminals as top-level tabs, closing) AND the
 * editor behaviour the buffer machinery owns (dirty/save, external-change
 * reconcile, one-shot Python diagnostics, the settings menu, autosave,
 * format-on-save). The real CodeMirror view + xterm need layout APIs jsdom lacks,
 * so both are stubbed; the stub re-exposes the buffer's `onChange`/`onSave`/`vim`/
 * `diagnostics` props so we assert through the public DOM + a faked tRPC client.
 */

let lastBufferProps: {
  vim?: boolean
  diagnostics?: ((doc: string) => unknown) | undefined
  onRun?: (() => void) | undefined
  markdownMode?: "render" | "source"
  projectEntries?: Array<{ name: string; relPath: string; kind: "file" | "dir" }>
} = {}

vi.mock("../../../../../Terminal", () => ({
  Terminal: ({
    inputKind,
    sessionId,
    onExit,
  }: {
    inputKind: "agent" | "terminal"
    sessionId?: string
    onExit?: (code: number) => void
  }) => (
    <div data-testid="terminal" data-input-kind={inputKind} data-session-id={sessionId}>
      <button type="button" data-testid="end-session" onClick={() => onExit?.(0)}>
        End
      </button>
    </div>
  ),
}))

vi.mock("../../../../../Editor/components/CodeMirrorBuffer", () => ({
  CodeMirrorBuffer: ({
    relPath,
    initialDoc,
    onChange,
    onSave,
    onRun,
    vim,
    diagnostics,
    markdownMode,
    projectEntries,
  }: {
    relPath: string
    initialDoc: string
    onChange: (doc: string) => void
    onSave: () => void
    onRun?: () => void
    vim?: boolean
    diagnostics?: (doc: string) => unknown
    markdownMode?: "render" | "source"
    projectEntries?: Array<{ name: string; relPath: string; kind: "file" | "dir" }>
  }) => {
    lastBufferProps = { vim, diagnostics, onRun, markdownMode, projectEntries }
    // Mirror CodeMirror: seed from initialDoc once on mount (live reloads remount
    // via a new React key), so the displayed doc only changes on a real remount.
    const [seeded] = useState(initialDoc)
    return (
      <div data-testid="editor-buffer">
        <pre data-testid="buffer-doc">{seeded}</pre>
        <span data-testid="buffer-path">{relPath}</span>
        <span data-testid="buffer-vim">{String(vim)}</span>
        <span data-testid="buffer-has-diagnostics">{String(Boolean(diagnostics))}</span>
        <span data-testid="buffer-markdown-mode">{markdownMode ?? "none"}</span>
        <span data-testid="buffer-project-entries">
          {projectEntries?.map((entry) => entry.relPath).join(",") ?? ""}
        </span>
        <button type="button" data-testid="buffer-type" onClick={() => onChange(`${seeded} EDIT`)}>
          type
        </button>
        <button type="button" data-testid="buffer-save" onClick={() => onSave()}>
          save
        </button>
        {onRun ? (
          <button type="button" data-testid="buffer-run" onClick={() => onRun()}>
            run
          </button>
        ) : null}
      </div>
    )
  },
}))

const { CentralPanel } = await import("./CentralPanel")
const { useCentralPanel } = await import("./useCentralPanel")
type CentralPanelRestoreState = import("./useCentralPanel").CentralPanelRestoreState

const DEFAULT_SETTINGS: EditorSettings = {
  autosave: false,
  vim: false,
  diagnosticsEnabled: false,
  typeChecker: "ty",
  formatOnSave: false,
  editorTheme: "default",
  customEditorThemes: [],
  pythonRunDestination: "central",
  chatPromptStyle: "cards",
  chatReactionShortcuts: ["👍", "👎", "❓", "🫣", "👀"],
  agentChatReactions: true,
  saveAgentChats: true,
  agentChatSearchEnabled: false,
  agentChatSearchScope: "project",
  limitChatToolOutput: false,
  chatCleanupPeriod: "month",
  structuredChat: false,
  latexProvider: "bundled",
  latexOutputDir: "build",
  showHiddenFiles: true,
  pagesReadHiddenFiles: false,
  confirmFileDelete: true,
  confirmOverleafCommit: true,
  papersFolder: "~/Papers",
  askPapersFolder: true,
  notesFolder: "~/Notes",
  taskAttachmentsFolder: "md/attachments",
  taskResourceStyle: "list",
  taskPriorityFormat: DEFAULT_TASK_PRIORITY_FORMAT,
  taskViewMode: "panel",
  showTasksWindowButton: false,
  confirmSubtaskDelete: true,
  reviewApprover: "user",
  reviewParts: { summary: true, code: true, artefacts: true },
  reviewerAgentId: "",
  specCheckStrictness: "normal",
  specCheckChecklist: [],
  specCheckAuto: false,
  specCheckAutoProjects: [],
  overleafCloneLocation: "ask",
  overleafCloneFolder: "",
  researchDiaryFormat: "md",
  analysisFormat: "md",
  experimentWrapper: false,
  experimentRunsFile: "EXPERIMENTS.md",
  experimentResultsFolder: "results",
  reportSkill: "experiment-report",
  planResearchSkill: "",
  autoResearchSkill: "",
}

const PY_DIAGNOSTIC = {
  source: "ruff" as const,
  severity: "warning" as const,
  line: 1,
  column: 1,
  message: "`os` imported but unused",
  code: "F401",
}

const ENV_RUNTIME = {
  source: "dot-venv" as const,
  displayName: "repo-x/.venv (3.13)",
  interpreterPath: "/workspace/.venv/bin/python",
  runStrategy: {
    kind: "environment" as const,
    command: "/workspace/.venv/bin/python",
    argsPrefix: [],
  },
}

const NO_ENV_RUNTIME = {
  source: null,
  displayName: "No virtual env",
  interpreterPath: "/usr/bin/python3",
  runStrategy: {
    kind: "python3" as const,
    command: "/usr/bin/python3",
    argsPrefix: [],
  },
}

let written: Array<{ relPath: string; content: string }>
let diskContent: string
let diskStat: { exists: boolean; mtimeMs: number; size: number }
let checkCalls: Array<{ relPath: string; typeChecker: string; lint: boolean }>
let checkResult: {
  diagnostics: (typeof PY_DIAGNOSTIC)[]
  toolsAvailable: boolean
  missing: string[]
}
let rememberedAgentId: string | null
let launchedAgents: string[]
let launchedWorkspaceModes: string[]

beforeEach(() => {
  window.history.replaceState({}, "", "/")
  window.localStorage.clear()
  lastBufferProps = {}
  written = []
  diskContent = "print('hi')\n"
  diskStat = { exists: true, mtimeMs: 1000, size: diskContent.length }
  checkCalls = []
  checkResult = { diagnostics: [PY_DIAGNOSTIC], toolsAvailable: true, missing: [] }
  rememberedAgentId = null
  launchedAgents = []
  launchedWorkspaceModes = []
})

afterEach(() => {
  vi.clearAllTimers()
})

function baseHandlers(treeName = "main.py", overrides: FakeHandlers = {}): FakeHandlers {
  return {
    "files.createFile": (input) => input,
    "files.tree": () => [{ name: treeName, relPath: treeName, kind: "file" as const }],
    "files.read": () => ({
      status: diskStat.exists ? "text" : "missing",
      exists: diskStat.exists,
      content: diskContent,
      baseline: diskStat,
    }),
    "files.stat": () => diskStat,
    "files.write": (input) => {
      const { relPath, content } = input as { relPath: string; content: string }
      written.push({ relPath, content })
      diskContent = content
      diskStat = { exists: true, mtimeMs: diskStat.mtimeMs + 10, size: content.length }
      return { bytes: content.length, baseline: diskStat, matchesWrittenContent: true }
    },
    "files.search": () => ({ hits: [], partial: false, skipped: [] }),
    "diagnostics.check": (input) => {
      const { relPath, typeChecker, lint } = input as {
        relPath: string
        typeChecker: string
        lint: boolean
      }
      checkCalls.push({ relPath, typeChecker, lint })
      return checkResult
    },
    "diagnostics.format": () => ({ toolsAvailable: true, changed: false, missing: [] }),
    "workspaces.spawnTerminal": () => ({ sessionId: "term-1" }),
    "terminal.list": () => [],
    "settings.get": () => ({ agents: { defaultAgentId: "claude-code" } }),
    "agents.startOptions": () => ({
      models: [],
      branches: ["main", "topic"],
      currentBranch: "main",
      gitAvailable: true,
      workspaceMode: "main",
      model: null,
      effort: null,
    }),
    "agents.list": () => [
      {
        id: "claude-code",
        label: "Claude Code",
        available: true,
        executable: "/usr/bin/claude",
      },
      { id: "codex", label: "Codex", available: false, executable: "codex" },
    ],
    "agents.projectChoice": () => ({ agentId: rememberedAgentId, storage: "app" }),
    "agents.setProjectChoice": (input) => {
      rememberedAgentId = (input as { agentId: string }).agentId
      return { agentId: rememberedAgentId, storage: "app" }
    },
    "sessions.start": (input) => {
      const launch = input as { agentId: string; workspaceMode: string }
      launchedAgents.push(launch.agentId)
      launchedWorkspaceModes.push(launch.workspaceMode)
      return { sessionId: `agent-${launchedAgents.length}`, workspaceId: "ws-1", kind: "branch" }
    },
    "python.resolve": () => ENV_RUNTIME,
    "python.resolveLocal": () => null,
    "python.options": () => [
      {
        path: "/workspace/.venv",
        displayName: ENV_RUNTIME.displayName,
        interpreterPath: ENV_RUNTIME.interpreterPath,
      },
    ],
    "python.select": () => ENV_RUNTIME,
    "python.runFile": () => ({ sessionId: "python-term-1", runtime: ENV_RUNTIME }),
    "terminal.kill": () => ({ ok: true }),
    // A server without `sessions.resume` unless a test says otherwise.
    "server.hello": () => ({ capabilities: [] }),
    "system.pickDirectory": () => null,
    "system.pickFile": () => null,
    ...overrides,
  }
}

function Harness({
  client,
  settings,
  onUpdate,
  initialSession,
  activatedSession,
  initialState,
  onPinFile,
  leftColumn,
  gitAvailable,
}: {
  gitAvailable?: boolean
  client: ReturnType<typeof createFakeTrpcClient>
  settings: EditorSettings
  onUpdate: (patch: Partial<EditorSettings>) => void
  initialSession?: {
    kind: "agent"
    sessionId: string
    label: string
    wsKind: "branch" | "worktree"
  }
  activatedSession?: {
    kind: "agent"
    sessionId: string
    label: string
    wsKind: "branch" | "worktree"
  }
  initialState?: CentralPanelRestoreState
  onPinFile?: (relPath: string) => void
  leftColumn?: import("./CentralPanel").CentralPanelLeftColumn
}) {
  const controller = useCentralPanel({
    origin: "project",
    client,
    workspaceId: "ws-1",
    projectId: "p-1",
    settings,
    initialSession,
    initialState,
  })
  useEffect(() => {
    if (activatedSession) controller.attachSession(activatedSession)
  }, [activatedSession, controller.attachSession])
  const t = useTranslate()
  // Stands in for the project route, which owns the per-project left Files column state.
  const [filesPanelOpen, setFilesPanelOpen] = useState(false)
  return (
    <div>
      <button
        type="button"
        data-testid="open-project-reference"
        onClick={() =>
          controller.openZotero({
            title: "Field survey",
            collection: "Papers",
            authors: [],
            filename: "notes.md",
            path: "/sample/zotero/Papers--Z-SURVEY01/notes--FIELD001.md",
          })
        }
      />
      <FilesPanel
        workspaceId="ws-1"
        onOpenFile={controller.openFile}
        activeRelPath={controller.editor.active?.relPath}
      />
      <CentralPanel
        controller={controller}
        gitAvailable={gitAvailable}
        client={client}
        workspaceId="ws-1"
        openFileFinder={false}
        onFileFinderOpened={() => {}}
        settings={settings}
        onUpdateEditorSettings={onUpdate}
        rightSidebarCollapsed={false}
        onExpandRightSidebar={() => {}}
        filesPanelOpen={filesPanelOpen}
        onFilesPanelOpenChange={setFilesPanelOpen}
        onPinFile={onPinFile}
        leftColumn={leftColumn}
        launcherTitle={t("Open something to get started")}
      />
    </div>
  )
}

function renderPanel(
  handlers: FakeHandlers = baseHandlers(),
  settings: EditorSettings = DEFAULT_SETTINGS,
  onUpdate: (patch: Partial<EditorSettings>) => void = () => {},
  initialSession?: {
    kind: "agent"
    sessionId: string
    label: string
    wsKind: "branch" | "worktree"
  },
  activatedSession?: {
    kind: "agent"
    sessionId: string
    label: string
    wsKind: "branch" | "worktree"
  },
  onPinFile?: (relPath: string) => void,
  initialState?: CentralPanelRestoreState,
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const client = createFakeTrpcClient(handlers)
  return render(
    <AppProviders client={client} queryClient={queryClient}>
      <Harness
        client={client}
        settings={settings}
        onUpdate={onUpdate}
        initialSession={initialSession}
        activatedSession={activatedSession}
        initialState={initialState}
        onPinFile={onPinFile}
      />
    </AppProviders>,
  )
}

function renderStatefulPanel(handlers: FakeHandlers, initialSettings: EditorSettings) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const client = createFakeTrpcClient(handlers)

  function StatefulHarness() {
    const [settings, setSettings] = useState(initialSettings)
    return (
      <Harness
        client={client}
        settings={settings}
        onUpdate={(patch) => setSettings((current) => ({ ...current, ...patch }))}
      />
    )
  }

  render(
    <AppProviders client={client} queryClient={queryClient}>
      <StatefulHarness />
    </AppProviders>,
  )
}

async function openFile() {
  fireEvent.click(await screen.findByTestId("file-tree-file"))
  await screen.findByTestId("editor-buffer")
}

describe("CentralPanel — panel", () => {
  test("translates launcher controls without changing file data", async () => {
    window.localStorage.setItem("pi-lab.interface.language", "es")
    renderPanel()

    expect(await screen.findByText("Abre algo para empezar")).toBeTruthy()
    expect(screen.getByTestId("central-add-menu").getAttribute("aria-label")).toBe("Añadir panel")
  })

  test("robot uses the Settings default when no project agent is set", async () => {
    renderPanel()
    await waitFor(() =>
      expect(screen.getByTestId("central-new-agent").hasAttribute("disabled")).toBe(false),
    )
    fireEvent.click(screen.getByTestId("central-new-agent"))
    await screen.findByTestId("start-branch")
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }))
    await screen.findByTestId("terminal")
    expect(rememberedAgentId).toBeNull()
    expect(launchedAgents).toEqual(["claude-code"])
    expect(launchedWorkspaceModes).toEqual(["main"])
  })

  test("an unavailable configured agent opens the chooser", async () => {
    rememberedAgentId = "codex"
    renderPanel()
    await waitFor(() =>
      expect(screen.getByTestId("central-new-agent").hasAttribute("disabled")).toBe(false),
    )
    fireEvent.click(screen.getByTestId("central-new-agent"))
    expect(await screen.findByTestId("new-agent-dialog")).toBeTruthy()
    fireEvent.click(screen.getByLabelText("Claude Code"))
    await screen.findByTestId("start-branch")
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }))
    await screen.findByTestId("terminal")
    expect(rememberedAgentId).toBe("codex")
  })

  test("Remember choice saves the agent and session mode globally after launch", async () => {
    const saveAgent = vi.fn((patch) => patch)
    const saveMode = vi.fn((patch) => patch)
    renderPanel(
      baseHandlers("main.py", {
        "settings.updateAgents": saveAgent,
        "settings.updateEditor": saveMode,
        "agents.list": () => [
          { id: "codex", label: "Codex", available: true, executable: "/usr/bin/codex" },
        ],
        "agents.startOptions": () => ({
          models: [],
          branches: ["main"],
          currentBranch: "main",
          gitAvailable: true,
          workspaceMode: "main",
          chatModes: ["default"],
        }),
      }),
    )
    await waitFor(() =>
      expect(screen.getByTestId("central-new-agent").hasAttribute("disabled")).toBe(false),
    )
    fireEvent.click(screen.getByTestId("central-new-agent"))
    fireEvent.click(await screen.findByTestId("start-chat"))
    fireEvent.click(screen.getByLabelText("Remember choice"))
    expect(saveAgent).not.toHaveBeenCalled()
    expect(saveMode).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }))
    await waitFor(() => expect(saveAgent).toHaveBeenCalledWith({ defaultAgentId: "codex" }))
    await waitFor(() => expect(saveMode).toHaveBeenCalledWith({ structuredChat: true }))
    expect(rememberedAgentId).toBeNull()
  })

  test("structured picker hides unsupported terminal options on the selected server", async () => {
    rememberedAgentId = "codex"
    renderPanel(
      baseHandlers("main.py", {
        "agents.list": () => [
          { id: "codex", label: "Codex", available: true, executable: "/usr/bin/codex" },
        ],
        "agents.startOptions": () => ({
          models: ["fixture-model"],
          modelLabels: { "fixture-model": "Fixture Model" },
          branches: ["main"],
          currentBranch: "main",
          gitAvailable: true,
          workspaceMode: "main",
          model: null,
          effort: "high",
          chatModes: ["default"],
        }),
      }),
    )
    await waitFor(() =>
      expect(screen.getByTestId("central-new-agent").hasAttribute("disabled")).toBe(false),
    )
    fireEvent.click(screen.getByTestId("central-new-agent"))
    await screen.findByTestId("start-branch")
    const model = await screen.findByRole("combobox", { name: "Model" })
    expect(screen.getByRole("option", { name: "Fixture Model" })).toBeTruthy()
    const custom = screen.getByRole("option", { name: "Custom" }) as HTMLOptionElement
    fireEvent.change(model, { target: { value: custom.value } })
    fireEvent.change(screen.getByRole("textbox", { name: "Custom" }), {
      target: { value: "custom-model" },
    })
    expect(screen.getByTestId("start-custom-model")).toHaveProperty("value", "custom-model")
    fireEvent.change(model, { target: { value: "fixture-model" } })
    expect(screen.queryByRole("textbox", { name: "Custom" })).toBeNull()
    expect(screen.getByTestId("start-effort")).toBeTruthy()
    fireEvent.change(model, { target: { value: custom.value } })
    fireEvent.click(screen.getByTestId("start-chat"))
    expect(screen.queryByRole("textbox", { name: "Custom" })).toBeNull()
    expect(screen.queryByTestId("start-effort")).toBeNull()
    for (const name of ["never", "danger-full-access", "approve-for-me"])
      expect(screen.queryByRole("option", { name })).toBeNull()
    expect(screen.getByRole("option", { name: "Read Only" })).toBeTruthy()
  })

  test("robot preselects the remembered harness while plus Agent reopens the chooser", async () => {
    rememberedAgentId = "claude-code"
    renderPanel(
      baseHandlers("main.py", {
        "agents.list": () => [
          {
            id: "claude-code",
            label: "Claude Code",
            available: true,
            executable: "/usr/bin/claude",
          },
          { id: "codex", label: "Codex", available: true, executable: "/usr/bin/codex" },
        ],
      }),
    )
    await waitFor(() =>
      expect(screen.getByTestId("central-new-agent").hasAttribute("disabled")).toBe(false),
    )
    fireEvent.click(screen.getByTestId("central-new-agent"))
    await screen.findByTestId("start-branch")
    expect(screen.getByTestId<HTMLSelectElement>("start-permission").value).toBe("auto")
    fireEvent.change(screen.getByTestId("start-permission"), { target: { value: "full" } })
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }))
    await screen.findByTestId("terminal")
    expect(launchedAgents).toEqual(["claude-code"])

    fireEvent.click(screen.getByTestId("central-add-menu"))
    fireEvent.click(screen.getByTestId("central-add-agent"))
    expect(await screen.findByTestId("new-agent-dialog")).toBeTruthy()
    fireEvent.change(screen.getByTestId("start-permission"), { target: { value: "plan" } })
    fireEvent.click(screen.getByLabelText("Codex"))
    const branch = await screen.findByTestId("start-branch")
    fireEvent.change(branch, { target: { value: "topic" } })
    expect(screen.queryByLabelText("Sandbox")).toBeNull()
    expect(screen.getByTestId<HTMLSelectElement>("start-permission").value).toBe("approve-for-me")
    fireEvent.change(screen.getByTestId("start-permission"), { target: { value: "read-only" } })
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }))
    await waitFor(() => expect(launchedAgents).toHaveLength(2))
    expect(rememberedAgentId).toBe("claude-code")
    expect(launchedAgents).toEqual(["claude-code", "codex"])

    fireEvent.click(screen.getByTestId("central-new-agent"))
    expect(((await screen.findByTestId("start-branch")) as HTMLSelectElement).value).toBe("topic")
    expect(screen.getByTestId<HTMLSelectElement>("start-permission").value).toBe("auto")
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }))
    await waitFor(() => expect(launchedAgents).toEqual(["claude-code", "codex", "claude-code"]))
  })

  test("New session shows agent icons in order and explains missing commands without Git", async () => {
    const client = createFakeTrpcClient(
      baseHandlers("main.py", {
        "agents.list": () =>
          BUILTIN_AGENTS.map(({ id, label, command }) => ({
            id,
            label,
            executable: command,
            available: id !== "gemini",
          })),
      }),
    )
    render(
      <AppProviders client={client} queryClient={new QueryClient()}>
        <Harness
          client={client}
          settings={DEFAULT_SETTINGS}
          onUpdate={() => {}}
          gitAvailable={false}
        />
      </AppProviders>,
    )
    fireEvent.click(screen.getByTestId("central-add-menu"))
    fireEvent.click(screen.getByTestId("central-add-agent"))
    const chooser = within(await screen.findByTestId("new-agent-dialog"))
    expect(chooser.queryByText(/Start one CLI/)).toBeNull()
    const options = await chooser.findAllByRole<HTMLInputElement>("radio", {
      name: /Codex|Claude Code|Gemini|Pi|OpenCode/,
    })
    expect(options.map((option) => option.value)).toEqual([
      "codex",
      "claude-code",
      "gemini",
      "pi",
      "omp",
      "opencode",
    ])
    for (const option of options) expect(option.closest("label")?.querySelector("img")).toBeTruthy()
    const gemini = chooser.getByLabelText("Gemini")
    fireEvent.click(gemini)
    const help = chooser.getByRole("dialog", { name: /Gemini/ })
    expect(help.textContent).toContain("Not detected")
    expect(help.textContent).toContain("PATH")
    expect(help.textContent).toContain("agy")
    expect(help.textContent).toContain("https://antigravity.google/cli/install.sh")
    fireEvent.click(within(help).getByRole("button", { name: "Close" }))
    expect(chooser.getByRole<HTMLButtonElement>("button", { name: "Start agent" }).disabled).toBe(
      true,
    )
    fireEvent.click(gemini)
    expect(chooser.getByRole("dialog", { name: /Gemini/ })).toBeTruthy()
  })

  test("New session omits placeholder modes and lets a launch choose Main or Worktree", async () => {
    renderPanel()
    await waitFor(() =>
      expect(screen.getByTestId("launcher-agent").hasAttribute("disabled")).toBe(false),
    )
    fireEvent.click(screen.getByTestId("central-add-menu"))
    fireEvent.click(screen.getByTestId("central-add-agent"))
    const dialog = await screen.findByTestId("new-agent-dialog")
    expect(within(dialog).queryByRole("radio", { name: "Chat" })).toBeNull()
    expect(within(dialog).queryByRole("radio", { name: "Terminal" })).toBeNull()
    expect(within(dialog).getByLabelText("Main")).toBeTruthy()

    fireEvent.click(within(dialog).getByLabelText("Worktree"))
    fireEvent.click(within(dialog).getByLabelText("Claude Code"))
    await screen.findByTestId("start-branch")
    fireEvent.click(within(dialog).getByRole("button", { name: "Start agent" }))
    await waitFor(() => expect(launchedWorkspaceModes).toEqual(["worktree"]))
  })

  test("the toolbar creates Terminal and Document panes", async () => {
    renderPanel()
    fireEvent.click(screen.getByTestId("central-new-terminal"))
    expect((await screen.findByTestId("terminal")).getAttribute("data-input-kind")).toBe("terminal")

    fireEvent.click(screen.getByTestId("central-new-markdown"))
    fireEvent.change(screen.getByLabelText("File name"), { target: { value: "article.md" } })
    fireEvent.click(screen.getByRole("button", { name: "Create and open" }))
    expect((await screen.findByTestId("buffer-path")).textContent).toBe("article.md")
    expect(screen.getByTestId("central-new-terminal")).toBeTruthy()
    expect(screen.getByTestId("central-new-markdown")).toBeTruthy()
    expect(screen.getByTestId("central-settings-divider")).toBeTruthy()
  })

  test("dismisses the add menu on Escape or an outside click, and dismisses New session outside", async () => {
    renderPanel()
    fireEvent.click(screen.getByTestId("central-add-menu"))
    expect(screen.getByTestId("central-add-menu-options")).toBeTruthy()
    expect(screen.getByRole("menuitem", { name: "Start agent" })).toBeTruthy()
    fireEvent.keyDown(document, { key: "Escape" })
    expect(screen.queryByTestId("central-add-menu-options")).toBeNull()

    fireEvent.click(screen.getByTestId("central-add-menu"))
    fireEvent.pointerDown(document.body)
    expect(screen.queryByTestId("central-add-menu-options")).toBeNull()

    fireEvent.click(screen.getByTestId("central-add-menu"))
    fireEvent.click(screen.getByTestId("central-add-agent"))
    const dialog = await screen.findByTestId("new-agent-dialog")
    fireEvent.mouseDown(dialog)
    expect(screen.queryByTestId("new-agent-dialog")).toBeNull()

    fireEvent.click(screen.getByTestId("central-add-menu"))
    fireEvent.click(screen.getByTestId("central-add-agent"))
    await screen.findByTestId("new-agent-dialog")
    fireEvent.keyDown(document, { key: "Escape" })
    expect(screen.queryByTestId("new-agent-dialog")).toBeNull()
  })

  test("the add menu starts a terminal and names a new file", async () => {
    renderPanel()
    fireEvent.click(screen.getByTestId("central-add-menu"))
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Start agent",
      "New terminal",
      "New file",
    ])
    fireEvent.click(screen.getByRole("menuitem", { name: "New terminal" }))
    expect(screen.queryByTestId("central-add-menu-options")).toBeNull()
    expect(await screen.findByTestId("terminal")).toBeTruthy()

    fireEvent.click(screen.getByTestId("central-add-menu"))
    fireEvent.click(screen.getByRole("menuitem", { name: "New file" }))
    fireEvent.change(screen.getByLabelText("File name"), { target: { value: "article.md" } })
    fireEvent.click(screen.getByRole("button", { name: "Create and open" }))
    expect((await screen.findByTestId("buffer-path")).textContent).toBe("article.md")
  })

  test("surfaces an agent spawn failure in the central panel", async () => {
    renderPanel(
      baseHandlers("main.py", {
        "sessions.start": () => {
          throw new Error("Claude Code could not be spawned")
        },
      }),
    )
    await waitFor(() =>
      expect(screen.getByTestId("launcher-agent").hasAttribute("disabled")).toBe(false),
    )
    fireEvent.click(screen.getByTestId("launcher-agent"))
    fireEvent.click(await screen.findByLabelText("Claude Code"))
    await screen.findByTestId("start-branch")
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }))

    expect((await screen.findByTestId("central-error")).textContent).toContain(
      "Claude Code could not be spawned",
    )
  })

  test("orders the standalone add menu immediately before the direct robot control", async () => {
    renderPanel()
    const add = screen.getByTestId("central-add-menu")
    const robot = screen.getByTestId("central-new-agent")
    expect(add.compareDocumentPosition(robot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(add.parentElement?.nextElementSibling).toBe(robot)
    expect(robot.getAttribute("aria-label")).toBe("New agent")
  })

  test("shows the launcher when nothing is open", () => {
    renderPanel()
    expect(screen.getByTestId("central-launcher")).toBeTruthy()
    expect(screen.getByTestId("central-launcher-title").textContent).toBe(
      "Open something to get started",
    )
    expect(screen.getByTestId("launcher-agent").textContent).toContain("New agent")
    expect(screen.getByTestId("launcher-terminal").textContent).toContain("New terminal")
    expect(screen.getByTestId("launcher-file").textContent).toContain("New file")
    expect(screen.getByTestId("launcher-agent").getAttribute("data-feature-help")).toBe(
      "Start a coding agent in this project workspace.",
    )
    expect(screen.getByTestId("launcher-terminal").getAttribute("data-feature-help")).toBe(
      "Open an interactive shell in this project workspace.",
    )
    expect(screen.getByTestId("launcher-file").getAttribute("data-feature-help")).toBe(
      "Find and open a project file in the built-in editor.",
    )
  })

  test("opening a file from the tree adds a file tab and shows the buffer", async () => {
    renderPanel()
    expect((await screen.findByTestId("file-tree-file")).getAttribute("data-feature-label")).toBe(
      "File",
    )
    await openFile()

    const tab = screen.getByTestId("central-tab")
    expect(tab.getAttribute("data-tab-kind")).toBe("file")
    expect(
      within(tab).getByRole("button", { name: "main.py" }).getAttribute("data-feature-help"),
    ).toBe("Switch to this open file in the built-in editor.")
    expect(screen.getByTestId("buffer-doc").textContent).toBe("print('hi')\n")
    expect(screen.getByTestId("file-tree-focused").getAttribute("aria-label")).toBe(
      "Focused in editor",
    )
    expect(screen.queryByTestId("central-launcher")).toBeNull()
    // Freshly opened ⇒ not dirty.
    expect(screen.queryByTestId("central-tab-dirty")).toBeNull()
  })

  test("the launcher opens a plain terminal as a session tab", async () => {
    renderPanel()
    fireEvent.click(screen.getByTestId("launcher-terminal"))

    const terminal = await screen.findByTestId("terminal")
    expect(terminal.getAttribute("data-session-id")).toBe("term-1")
    expect(terminal.getAttribute("data-input-kind")).toBe("terminal")
    expect(screen.getByTestId("central-tab").getAttribute("data-tab-kind")).toBe("terminal")
    expect(
      within(screen.getByTestId("central-tab"))
        .getByTestId("central-tab-select")
        .getAttribute("data-feature-help"),
    ).toBe("Switch to this interactive shell terminal.")
  })

  /** ⇧⌘D splits the focused terminal into a new split holding a new terminal; ⌘D (dictation) does not. */
  test("the split shortcut opens a new terminal in a new split", async () => {
    let spawned = 0
    const { container } = renderPanel(
      baseHandlers("main.py", {
        "workspaces.spawnTerminal": () => ({ sessionId: `term-${++spawned}` }),
      }),
    )
    fireEvent.click(screen.getByTestId("launcher-terminal"))
    await screen.findByTestId("terminal")

    // Split right has no default binding: ⌘D belongs to dictation.
    fireEvent.keyDown(window, { key: "d", metaKey: true })
    expect(screen.getAllByTestId("terminal")).toHaveLength(1)

    fireEvent.keyDown(window, { key: "d", metaKey: true, shiftKey: true })

    await waitFor(() => expect(screen.getAllByTestId("terminal")).toHaveLength(2))
    expect(spawned).toBe(2)
    // One terminal in each split: the new terminal must not land in the old split.
    expect(
      [...container.querySelectorAll(".dv-groupview")].map(
        (group) => group.querySelectorAll(".dv-tab").length,
      ),
    ).toEqual([1, 1])
  })

  /** Split shortcuts only split terminals; on a file the key is left to the editor. */
  test("the split shortcut on a file does nothing and leaves the key to the editor", async () => {
    const { container } = renderPanel()
    await openFile()

    const event = new KeyboardEvent("keydown", {
      key: "D",
      metaKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    window.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(false)
    expect(screen.queryByTestId("quick-open")).toBeNull()
    expect(container.querySelectorAll(".dv-groupview")).toHaveLength(1)
  })

  /** ⌘T does what the robot button does: it starts the remembered terminal agent. */
  test("the new-session shortcut opens a terminal agent like the New agent button", async () => {
    renderPanel()
    await waitFor(() =>
      expect(screen.getByTestId("central-new-agent").hasAttribute("disabled")).toBe(false),
    )

    const event = new KeyboardEvent("keydown", {
      key: "t",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    })
    window.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
    await screen.findByTestId("start-branch")
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }))
    await screen.findByTestId("terminal")
    expect(launchedAgents).toEqual(["claude-code"])
    expect(launchedWorkspaceModes).toEqual(["main"])
  })

  /** ⌘T pressed while the agent list is still loading opens the agent once it loads. */
  test("the new-session shortcut pressed before the agents load opens the agent when they load", async () => {
    renderPanel()
    expect(screen.getByTestId("central-new-agent").hasAttribute("disabled")).toBe(true)

    const event = new KeyboardEvent("keydown", {
      key: "t",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    })
    window.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
    await screen.findByTestId("start-branch")
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }))
    await screen.findByTestId("terminal")
    expect(launchedAgents).toEqual(["claude-code"])
  })

  /** With "Terminal" chosen in Settings → Shortcuts, ⌘T opens a plain terminal. */
  test("the new-session shortcut opens a plain terminal when Settings chooses Terminal", async () => {
    window.localStorage.setItem("pi-lab.shortcuts.newSessionKind", "terminal")
    renderPanel()

    fireEvent.keyDown(window, { key: "t", metaKey: true })

    const terminal = await screen.findByTestId("terminal")
    expect(terminal.getAttribute("data-input-kind")).toBe("terminal")
    expect(launchedAgents).toEqual([])
  })

  /** An open dialog keeps the key: ⌘T does not start a session behind it. */
  test("the new-session shortcut does nothing while the agent chooser is open", async () => {
    renderPanel()
    fireEvent.click(screen.getByTestId("central-add-menu"))
    fireEvent.click(screen.getByTestId("central-add-agent"))
    await screen.findByTestId("new-agent-dialog")

    fireEvent.keyDown(window, { key: "t", metaKey: true })

    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(launchedAgents).toEqual([])
    expect(screen.queryByTestId("terminal")).toBeNull()
  })

  test("closing a terminal tab terminates its PTY instead of leaving a hidden session", async () => {
    const killed: string[] = []
    renderPanel(
      baseHandlers("main.py", {
        "terminal.kill": (input) => {
          killed.push((input as { sessionId: string }).sessionId)
          return { ok: true }
        },
      }),
    )
    fireEvent.click(screen.getByTestId("launcher-terminal"))
    await screen.findByTestId("terminal")

    fireEvent.click(screen.getByTestId("central-tab-close"))

    await waitFor(() => expect(killed).toEqual(["term-1"]))
    expect(screen.getByTestId("central-launcher")).toBeTruthy()
    expect(screen.queryByTestId("terminal")).toBeNull()
  })

  test("restoration reattaches live sessions and recreates missing sessions from launch config", async () => {
    const spawned: unknown[] = []
    const launched: unknown[] = []
    const choice = {
      model: "fixture-model",
      effort: null,
      permissionMode: "plan",
      sandbox: null,
      approvalPolicy: null,
      branch: null,
      rememberPermission: true,
    }
    const initialState: CentralPanelRestoreState = {
      buffers: [],
      activeRelPath: null,
      sessions: [
        {
          id: "pane-1",
          kind: "terminal",
          sessionId: "live-terminal",
          label: "Terminal",
          launch: { type: "terminal" },
        },
        {
          id: "pane-2",
          kind: "agent",
          sessionId: "dead-agent",
          label: "Claude Code",
          wsKind: "worktree",
          launch: { type: "agent", agentId: "claude-code", workspaceMode: "worktree", choice },
        },
      ],
      active: { type: "session", id: "pane-2" },
      belowEditorRun: null,
    }
    renderPanel(
      baseHandlers("main.py", {
        "terminal.list": () => [
          { id: "live-terminal", pid: 1, cols: 80, rows: 24, alive: true, createdAt: 1 },
        ],
        "workspaces.spawnTerminal": (input) => {
          spawned.push(input)
          return { sessionId: "unexpected-terminal" }
        },
        "sessions.start": (input) => {
          launched.push(input)
          return { sessionId: "recreated-agent", workspaceId: "ws-new", kind: "worktree" }
        },
      }),
      DEFAULT_SETTINGS,
      () => {},
      undefined,
      undefined,
      undefined,
      initialState,
    )

    await waitFor(() => {
      const ids = screen
        .getAllByTestId("terminal")
        .map((terminal) => terminal.getAttribute("data-session-id"))
      expect(ids).toEqual(["live-terminal", "recreated-agent"])
    })
    expect(spawned).toEqual([])
    expect(launched).toEqual([
      {
        projectId: "p-1",
        origin: "project",
        agentId: "claude-code",
        workspaceMode: "worktree",
        launchId: expect.any(String),
        ...choice,
        rememberPermission: false,
      },
    ])
    const activeTab = screen
      .getAllByTestId("central-tab")
      .find((tab) => tab.getAttribute("data-active") === "true")
    expect(activeTab?.textContent).toContain("Claude Code")
  })

  describe("agent tabs after a restart (faked server)", () => {
    /** One saved agent tab whose PTY session the daemon no longer has. */
    const goneAgent: CentralPanelRestoreState = {
      buffers: [],
      activeRelPath: null,
      sessions: [
        {
          id: "pane-1",
          kind: "agent",
          sessionId: "gone-agent",
          label: "Claude Code",
          wsKind: "branch",
          launch: { type: "agent", agentId: "claude-code", workspaceMode: "policy" },
        },
      ],
      active: { type: "session", id: "pane-1" },
      belowEditorRun: null,
    }

    function renderRestore(handlers: FakeHandlers) {
      renderPanel(
        baseHandlers("main.py", {
          "server.hello": () => ({ capabilities: ["agent-resume"] }),
          ...handlers,
        }),
        DEFAULT_SETTINGS,
        () => {},
        undefined,
        undefined,
        undefined,
        goneAgent,
      )
    }

    function outcomeBadge(): HTMLElement {
      return screen.getByTestId("session-restore-outcome")
    }

    test("attaches to the agent the server resumed at start; the tab shows resumed", async () => {
      const asked: unknown[] = []
      renderRestore({
        "sessions.restored": (input) => {
          asked.push(input)
          return { outcome: "resumed", sessionId: "resumed-agent", kind: "worktree" }
        },
      })
      await waitFor(() =>
        expect(screen.getByTestId("terminal").getAttribute("data-session-id")).toBe(
          "resumed-agent",
        ),
      )
      expect(asked).toEqual([{ sessionId: "gone-agent" }])
      expect(launchedAgents).toEqual([])
      expect(outcomeBadge().getAttribute("data-outcome")).toBe("resumed")
      expect(outcomeBadge().textContent).toBe("resumed")
      expect(screen.getByTestId("kind-badge").getAttribute("data-kind")).toBe("worktree")
    })

    test("attaches to an agent the server started fresh; the tab shows fresh", async () => {
      renderRestore({
        "sessions.restored": () => ({ outcome: "fresh", sessionId: "fresh-agent", kind: "branch" }),
      })
      await waitFor(() =>
        expect(screen.getByTestId("terminal").getAttribute("data-session-id")).toBe("fresh-agent"),
      )
      expect(launchedAgents).toEqual([])
      expect(outcomeBadge().getAttribute("data-outcome")).toBe("fresh")
    })

    test("an agent that was not running before the restart is not started; its tab closes", async () => {
      renderRestore({ "sessions.restored": () => ({ outcome: "none" }) })
      await waitFor(() => expect(screen.queryByTestId("central-tab")).toBeNull())
      expect(launchedAgents).toEqual([])
      expect(screen.queryByTestId("terminal")).toBeNull()
    })

    test("a server without restarts starts the agent fresh, as before", async () => {
      renderRestore({
        "server.hello": () => ({ capabilities: [] }),
        "sessions.restored": () => {
          throw new Error("an older server has no sessions.restored")
        },
      })
      await waitFor(() =>
        expect(screen.getByTestId("terminal").getAttribute("data-session-id")).toBe("agent-1"),
      )
      expect(launchedAgents).toEqual(["claude-code"])
      expect(outcomeBadge().getAttribute("data-outcome")).toBe("fresh")
    })

    test("a failed restart keeps the tab, shows why, and closing it stops nothing", async () => {
      const killed: string[] = []
      renderRestore({
        "sessions.restored": () => ({
          outcome: "failed",
          reason: "No conversation found with session ID: 1234",
        }),
        "terminal.kill": (input) => {
          killed.push((input as { sessionId: string }).sessionId)
          return { ok: true }
        },
      })
      const notice = await screen.findByTestId("session-resume-failed")
      expect(notice.textContent).toContain("No conversation found with session ID: 1234")
      expect(screen.queryByTestId("terminal")).toBeNull()
      expect(outcomeBadge().getAttribute("data-outcome")).toBe("failed")
      expect(launchedAgents).toEqual([])

      fireEvent.click(screen.getByTestId("central-tab-close"))
      expect(screen.queryByTestId("session-resume-failed")).toBeNull()
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(killed).toEqual([])
    })

    test("while the server has not restarted the agent yet, the tab waits for it", async () => {
      let asked = 0
      renderRestore({
        "sessions.restored": () => {
          asked += 1
          return asked < 3
            ? { outcome: "pending" }
            : { outcome: "resumed", sessionId: "resumed-later", kind: "branch" }
        },
      })
      await waitFor(
        () =>
          expect(screen.getByTestId("terminal").getAttribute("data-session-id")).toBe(
            "resumed-later",
          ),
        { timeout: 5_000 },
      )
      expect(asked).toBe(3)
      expect(launchedAgents).toEqual([])
      expect(outcomeBadge().getAttribute("data-outcome")).toBe("resumed")
    })

    test("an agent that still runs is attached, with nothing started and no outcome", async () => {
      renderRestore({
        "sessions.restored": () => ({ outcome: "running", sessionId: "still-running" }),
      })
      await waitFor(() =>
        expect(screen.getByTestId("terminal").getAttribute("data-session-id")).toBe(
          "still-running",
        ),
      )
      expect(launchedAgents).toEqual([])
      expect(screen.queryByTestId("session-restore-outcome")).toBeNull()
    })
  })

  test("leaving during restoration kills any newly recreated session instead of orphaning it", async () => {
    let resolveList!: (sessions: unknown[]) => void
    const listed = new Promise<unknown[]>((resolve) => {
      resolveList = resolve
    })
    const killed: string[] = []
    const initialState: CentralPanelRestoreState = {
      buffers: [],
      activeRelPath: null,
      sessions: [
        {
          id: "pane-1",
          kind: "terminal",
          sessionId: "dead-terminal",
          label: "Terminal",
          launch: { type: "terminal" },
        },
      ],
      active: { type: "session", id: "pane-1" },
      belowEditorRun: null,
    }
    const rendered = renderPanel(
      baseHandlers("main.py", {
        "terminal.list": () => listed,
        "workspaces.spawnTerminal": () => ({ sessionId: "unclaimed-terminal" }),
        "terminal.kill": (input) => {
          killed.push((input as { sessionId: string }).sessionId)
          return { ok: true }
        },
      }),
      DEFAULT_SETTINGS,
      () => {},
      undefined,
      undefined,
      undefined,
      initialState,
    )

    rendered.unmount()
    resolveList([])

    await waitFor(() => expect(killed).toContain("unclaimed-terminal"))
  })

  test("a task-launched agent is attached and focused on first render", async () => {
    renderPanel(baseHandlers(), DEFAULT_SETTINGS, () => {}, {
      kind: "agent",
      sessionId: "task-agent-1",
      label: "Implement parser",
      wsKind: "worktree",
    })

    const terminal = await screen.findByTestId("terminal")
    expect(terminal.getAttribute("data-session-id")).toBe("task-agent-1")
    expect(terminal.getAttribute("data-input-kind")).toBe("agent")
    const tab = screen.getByTestId("central-tab")
    expect(tab.getAttribute("data-tab-kind")).toBe("agent")
    expect(tab.textContent).toContain("Implement parser")
    expect(screen.queryByTestId("central-launcher")).toBeNull()
  })

  test("an activated live agent attaches once and an existing tab is selected exactly", async () => {
    const activation = {
      kind: "agent" as const,
      sessionId: "notified-agent-1",
      label: "Codex",
      wsKind: "branch" as const,
    }
    const { rerender } = (() => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      const client = createFakeTrpcClient(baseHandlers())
      const renderHarness = (activatedSession: typeof activation) => (
        <AppProviders client={client} queryClient={queryClient}>
          <Harness
            client={client}
            settings={DEFAULT_SETTINGS}
            onUpdate={() => {}}
            activatedSession={activatedSession}
          />
        </AppProviders>
      )
      const result = render(renderHarness(activation))
      return {
        rerender: (next: typeof activation) => result.rerender(renderHarness(next)),
      }
    })()

    expect((await screen.findByTestId("terminal")).getAttribute("data-session-id")).toBe(
      "notified-agent-1",
    )
    await openFile()
    expect(screen.getByTestId("editor-buffer")).toBeTruthy()
    rerender({ ...activation })
    await waitFor(() => expect(screen.getAllByTestId("terminal")).toHaveLength(1))
    expect(screen.getAllByTestId("central-tab")).toHaveLength(2)
    expect(
      screen
        .getAllByTestId("central-tab")
        .find((tab) => tab.getAttribute("data-tab-kind") === "agent")
        ?.getAttribute("data-active"),
    ).toBe("true")
  })

  test("closing the only tab returns to the launcher", async () => {
    renderPanel()
    await openFile()
    fireEvent.click(screen.getByTestId("central-tab-close"))
    await waitFor(() => expect(screen.getByTestId("central-launcher")).toBeTruthy())
  })

  test("opens a project Zotero attachment once in a read-only tab and closes it with Ctrl+W", async () => {
    renderPanel(
      baseHandlers("main.py", {
        "server.hello": () => ({ capabilities: ["project-zotero-viewer"] }),
        "science.library.resolveFile": () => ({
          ok: true,
          kind: "markdown",
          path: "/library/notes.md",
          size: 14,
          limitBytes: null,
        }),
        "science.library.readText": () => "# Survey sites",
      }),
    )
    const reference = screen.getByTestId("open-project-reference")
    fireEvent.click(reference)
    expect((await screen.findByTestId("library-viewer-markdown")).textContent).toContain(
      "Survey sites",
    )
    expect(screen.queryByTestId("editor-buffer")).toBeNull()
    await openFile()
    fireEvent.click(reference)
    await waitFor(() =>
      expect(
        screen.getByText("notes.md").closest("[data-active]")?.getAttribute("data-active"),
      ).toBe("true"),
    )
    expect(screen.getAllByTestId("central-tab")).toHaveLength(2)
    fireEvent.keyDown(window, { key: "w", ctrlKey: true })
    await waitFor(() => expect(screen.queryByTestId("library-viewer-markdown")).toBeNull())
    expect(screen.getByTestId("central-tab").textContent).toContain("main.py")
  })

  test("Ctrl+W closes the active tab and stays in the project (returns to the launcher)", async () => {
    renderPanel()
    await openFile()
    expect(screen.getByTestId("central-tab")).toBeTruthy()
    fireEvent.keyDown(window, { key: "w", metaKey: true })
    expect(screen.getByTestId("central-tab")).toBeTruthy()
    fireEvent.keyDown(window, { key: "w", ctrlKey: true })
    await waitFor(() => expect(screen.getByTestId("central-launcher")).toBeTruthy())
  })

  test("a failed file-open surfaces an error banner (no silent failure)", async () => {
    renderPanel(
      baseHandlers("main.py", {
        "files.read": async () => {
          throw new Error("read failed")
        },
      }),
    )
    fireEvent.click(await screen.findByTestId("file-tree-file"))

    // The open failed, so the body stays on the launcher — but the error is shown
    // at the panel level rather than swallowed.
    await waitFor(() => expect(screen.getByTestId("editor-error")).toBeTruthy())
    expect(screen.getByTestId("editor-error").textContent).toContain("main.py")
    expect(screen.getByTestId("central-launcher")).toBeTruthy()
  })
})

/** Send one Cmd+W request through the renderer responder (fake preload bridge). */
function pressCmdW(): boolean {
  let listener: ((request: CloseTabRequest) => void) | null = null
  const answers: boolean[] = []
  const uninstall = installCloseTabResponder({
    subscribe: (next) => {
      listener = next
      return () => {
        listener = null
      }
    },
    respond: (response) => answers.push(response.handled),
  })
  act(() => listener?.({ requestId: "cmd-w" }))
  uninstall()
  expect(answers).toHaveLength(1)
  return answers[0] as boolean
}

describe("CentralPanel — Cmd+W through the close-tab responder (fake bridge)", () => {
  test("a saved focused file closes and the app is not backgrounded", async () => {
    renderPanel()
    await openFile()
    expect(pressCmdW()).toBe(true)
    await waitFor(() => expect(screen.getByTestId("central-launcher")).toBeTruthy())
    expect(screen.queryByTestId("close-file-prompt")).toBeNull()
  })

  test("a dirty focused file asks first; Cancel keeps it, Discard closes without writing", async () => {
    renderPanel()
    await openFile()
    fireEvent.click(screen.getByTestId("buffer-type"))
    await waitFor(() => expect(screen.getByTestId("central-tab-dirty")).toBeTruthy())

    expect(pressCmdW()).toBe(true)
    const prompt = await screen.findByTestId("close-file-prompt")
    expect(prompt.textContent).toContain("main.py")
    // A second press while the prompt is open neither closes nor backgrounds.
    expect(pressCmdW()).toBe(true)
    fireEvent.click(within(prompt).getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(screen.queryByTestId("close-file-prompt")).toBeNull())
    expect(screen.getByTestId("central-tab-dirty")).toBeTruthy()

    expect(pressCmdW()).toBe(true)
    fireEvent.click(
      within(await screen.findByTestId("close-file-prompt")).getByRole("button", {
        name: "Discard",
      }),
    )
    await waitFor(() => expect(screen.getByTestId("central-launcher")).toBeTruthy())
    expect(written).toHaveLength(0)
  })

  test("Save in the prompt writes the file, then closes it", async () => {
    renderPanel()
    await openFile()
    fireEvent.click(screen.getByTestId("buffer-type"))
    await waitFor(() => expect(screen.getByTestId("central-tab-dirty")).toBeTruthy())
    expect(pressCmdW()).toBe(true)
    fireEvent.click(
      within(await screen.findByTestId("close-file-prompt")).getByRole("button", {
        name: "Save",
      }),
    )
    await waitFor(() => expect(screen.getByTestId("central-launcher")).toBeTruthy())
    expect(written).toEqual([{ relPath: "main.py", content: "print('hi')\n EDIT" }])
  })

  test("a failed save keeps the file open and shows why", async () => {
    renderPanel(
      baseHandlers("main.py", {
        "files.write": async () => {
          throw new Error("disk full")
        },
      }),
    )
    await openFile()
    fireEvent.click(screen.getByTestId("buffer-type"))
    await waitFor(() => expect(screen.getByTestId("central-tab-dirty")).toBeTruthy())
    expect(pressCmdW()).toBe(true)
    const prompt = await screen.findByTestId("close-file-prompt")
    fireEvent.click(within(prompt).getByRole("button", { name: "Save" }))
    await waitFor(() =>
      expect(screen.getByTestId("editor-error").textContent).toContain("Could not save main.py"),
    )
    expect(within(prompt).queryByRole("alert")).toBeNull()
    expect(screen.getByTestId("editor-error").textContent).toContain("disk full")
    expect(screen.getByTestId("central-tab-dirty")).toBeTruthy()
  })

  test("the tab × and Ctrl+W on a dirty file ask first; Cancel keeps it, Discard closes it", async () => {
    renderPanel()
    await openFile()
    fireEvent.click(screen.getByTestId("buffer-type"))
    await waitFor(() => expect(screen.getByTestId("central-tab-dirty")).toBeTruthy())

    fireEvent.click(screen.getByTestId("central-tab-close"))
    const prompt = await screen.findByTestId("close-file-prompt")
    fireEvent.click(within(prompt).getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(screen.queryByTestId("close-file-prompt")).toBeNull())
    expect(screen.getByTestId("central-tab-dirty")).toBeTruthy()

    fireEvent.keyDown(window, { key: "w", ctrlKey: true })
    fireEvent.click(
      within(await screen.findByTestId("close-file-prompt")).getByRole("button", {
        name: "Discard",
      }),
    )
    await waitFor(() => expect(screen.getByTestId("central-launcher")).toBeTruthy())
    expect(written).toHaveLength(0)
  })

  test("the tab × on a clean file closes it at once", async () => {
    renderPanel()
    await openFile()
    fireEvent.click(screen.getByTestId("central-tab-close"))
    expect(screen.queryByTestId("close-file-prompt")).toBeNull()
    await waitFor(() => expect(screen.getByTestId("central-launcher")).toBeTruthy())
  })

  test("an empty panel has no tab to close, so Cmd+W is not handled", () => {
    renderPanel()
    expect(pressCmdW()).toBe(false)
  })

  test("Cmd+W on a terminal tab asks first; Cancel keeps it, Close terminal stops it", async () => {
    const killed: string[] = []
    renderPanel(
      baseHandlers("main.py", {
        "terminal.kill": (input) => {
          killed.push((input as { sessionId: string }).sessionId)
          return { ok: true }
        },
      }),
    )
    fireEvent.click(screen.getByTestId("launcher-terminal"))
    await screen.findByTestId("terminal")

    expect(pressCmdW()).toBe(true)
    const prompt = await screen.findByTestId("close-session-prompt")
    expect(prompt.textContent).toContain("Close terminal?")
    // A second press while the prompt is open does nothing more.
    expect(pressCmdW()).toBe(true)
    fireEvent.click(within(prompt).getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(screen.queryByTestId("close-session-prompt")).toBeNull())
    expect(screen.getByTestId("central-tab").getAttribute("data-tab-kind")).toBe("terminal")
    expect(killed).toEqual([])

    expect(pressCmdW()).toBe(true)
    fireEvent.click(
      within(await screen.findByTestId("close-session-prompt")).getByRole("button", {
        name: "Close terminal",
      }),
    )
    await waitFor(() => expect(screen.getByTestId("central-launcher")).toBeTruthy())
    expect(killed).toEqual(["term-1"])
    expect(pressCmdW()).toBe(false)
  })

  test("Cmd+W on an agent tab asks before stopping the agent", async () => {
    const killed: string[] = []
    renderPanel(
      baseHandlers("main.py", {
        "terminal.kill": (input) => {
          killed.push((input as { sessionId: string }).sessionId)
          return { ok: true }
        },
      }),
      DEFAULT_SETTINGS,
      () => {},
      { kind: "agent", sessionId: "task-agent-1", label: "Implement parser", wsKind: "worktree" },
    )
    await screen.findByTestId("terminal")
    expect(pressCmdW()).toBe(true)
    const prompt = await screen.findByTestId("close-session-prompt")
    expect(prompt.textContent).toContain("Stop agent?")
    expect(prompt.textContent).toContain("Implement parser")
    expect(killed).toEqual([])
    fireEvent.click(within(prompt).getByRole("button", { name: "Stop agent" }))
    await waitFor(() => expect(screen.getByTestId("central-launcher")).toBeTruthy())
    expect(killed).toEqual(["task-agent-1"])
  })

  test("with a file and a terminal open, Cmd+W closes only the active terminal, then the file", async () => {
    renderPanel()
    await openFile()
    fireEvent.click(screen.getByTestId("central-new-terminal"))
    await screen.findByTestId("terminal")
    expect(screen.getAllByTestId("central-tab")).toHaveLength(2)

    expect(pressCmdW()).toBe(true)
    fireEvent.click(
      within(await screen.findByTestId("close-session-prompt")).getByRole("button", {
        name: "Close terminal",
      }),
    )
    await waitFor(() => expect(screen.getAllByTestId("central-tab")).toHaveLength(1))
    expect(screen.getByTestId("central-tab").getAttribute("data-tab-kind")).toBe("file")

    expect(pressCmdW()).toBe(true)
    await waitFor(() => expect(screen.getByTestId("central-launcher")).toBeTruthy())
  })

  test("Ctrl+W on a terminal tab asks first, like Cmd+W", async () => {
    renderPanel()
    fireEvent.click(screen.getByTestId("launcher-terminal"))
    await screen.findByTestId("terminal")
    fireEvent.keyDown(window, { key: "w", ctrlKey: true })
    const prompt = await screen.findByTestId("close-session-prompt")
    fireEvent.click(within(prompt).getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(screen.queryByTestId("close-session-prompt")).toBeNull())
    expect(screen.getByTestId("central-tab").getAttribute("data-tab-kind")).toBe("terminal")
  })
})

describe("CentralPanel — LaTeX Editor left column", () => {
  /** Stands in for the LaTeX Editor, which owns the Files section's collapsed state. */
  function LeftColumnHarness({ client }: { client: ReturnType<typeof createFakeTrpcClient> }) {
    const [filesOpen, setFilesOpen] = useState(true)
    return (
      <Harness
        client={client}
        settings={DEFAULT_SETTINGS}
        onUpdate={() => {}}
        leftColumn={{
          bottom: <div data-testid="outline-stub">Outline</div>,
          filesOpen,
          onFilesOpenChange: setFilesOpen,
        }}
      />
    )
  }

  test("shows the given content below the file tree, and the Files section collapses", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const client = createFakeTrpcClient(baseHandlers())
    render(
      <AppProviders client={client} queryClient={queryClient}>
        <LeftColumnHarness client={client} />
      </AppProviders>,
    )
    fireEvent.click(screen.getByTestId("central-files-toggle"))
    const column = screen.getByTestId("central-files-panel")
    const outline = within(column).getByTestId("outline-stub")
    const tree = await within(column).findByTestId("panel-files")
    expect(tree.compareDocumentPosition(outline) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // One "Files" header: the tree's own header carries the collapse chevron.
    expect(within(column).getAllByText("Files")).toHaveLength(1)
    const header = within(column).getByTestId("central-files-section")
    expect(header.getAttribute("aria-expanded")).toBe("true")
    fireEvent.click(header)
    expect(within(column).getByTestId("central-files-section").getAttribute("aria-expanded")).toBe(
      "false",
    )
    expect(within(column).queryByTestId("panel-files")).toBeNull()
    expect(within(column).getByTestId("outline-stub")).toBeTruthy()
  })

  test("the project view's column has no Files section header", () => {
    renderPanel()
    fireEvent.click(screen.getByTestId("central-files-toggle"))
    expect(screen.queryByTestId("central-files-section")).toBeNull()
  })
})

describe("CentralPanel — left Files panel", () => {
  test("the files toggle reveals a left Files column and flips its pressed state", () => {
    renderPanel()
    const toggle = screen.getByTestId("central-files-toggle")
    expect(toggle.getAttribute("aria-pressed")).toBe("false")
    expect(screen.queryByTestId("central-files-panel")).toBeNull()

    fireEvent.click(toggle)

    expect(toggle.getAttribute("aria-pressed")).toBe("true")
    expect(screen.getByTestId("central-files-panel")).toBeTruthy()
  })

  test("opening a file from the left tree opens it in the central editor", async () => {
    renderPanel()
    fireEvent.click(screen.getByTestId("central-files-toggle"))

    const panel = screen.getByTestId("central-files-panel")
    fireEvent.click(await within(panel).findByTestId("file-tree-file"))

    await screen.findByTestId("editor-buffer")
    const tab = screen.getByTestId("central-tab")
    expect(tab.getAttribute("data-tab-kind")).toBe("file")
    expect(screen.getByTestId("buffer-path").textContent).toBe("main.py")
  })

  test("right-clicking an editor file tab pins the file", async () => {
    const onPinFile = vi.fn()
    renderPanel(baseHandlers(), DEFAULT_SETTINGS, () => {}, undefined, undefined, onPinFile)
    fireEvent.click(screen.getByTestId("central-files-toggle"))
    const files = screen.getByTestId("central-files-panel")
    fireEvent.click(await within(files).findByRole("button", { name: "main.py" }))
    const tab = await screen.findByTestId("central-tab-select")
    fireEvent.contextMenu(tab)
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin to right side panel" }))
    expect(onPinFile).toHaveBeenCalledWith("main.py")
  })

  test("the left tree's right-click pin action works when onPinFile is threaded through", async () => {
    const pinned: string[] = []
    renderPanel(
      baseHandlers("notes.md"),
      DEFAULT_SETTINGS,
      () => {},
      undefined,
      undefined,
      (relPath) => pinned.push(relPath),
    )
    fireEvent.click(screen.getByTestId("central-files-toggle"))

    const panel = screen.getByTestId("central-files-panel")
    // Right-click the Markdown file row in the LEFT (central) tree to open its menu.
    fireEvent.contextMenu(await within(panel).findByTestId("file-tree-file"))
    fireEvent.click(await screen.findByTestId("file-tree-pin"))

    expect(pinned).toEqual(["notes.md"])
  })
})

/**
 * Each open file has its own mounted surface; dockview hides the inactive ones
 * with `visibility: hidden` on their overlay container. Returns the path shown
 * by the visible surface (computed visibility is inherited in jsdom).
 */
function visibleByTestId(testId: string): HTMLElement[] {
  return screen
    .queryAllByTestId(testId)
    .filter((el) => getComputedStyle(el).visibility !== "hidden")
}

function visibleBufferPath(): string | undefined {
  return screen
    .queryAllByTestId("buffer-path")
    .find((el) => getComputedStyle(el).visibility !== "hidden")?.textContent
}

describe("CentralPanel — editor behaviour", () => {
  /** Splits share one bottom bar: it names the focused tab and shows only that tab's controls. */
  test("one status bar follows the focused file", async () => {
    renderPanel(
      baseHandlers("notes.md", {
        "files.tree": () => [
          { name: "notes.md", relPath: "notes.md", kind: "file" as const },
          { name: "cli.ts", relPath: "cli.ts", kind: "file" as const },
        ],
      }),
    )
    const files = await screen.findAllByTestId("file-tree-file")
    const byPath = (relPath: string) =>
      files.find((file) => file.getAttribute("data-rel-path") === relPath) as HTMLElement

    fireEvent.click(byPath("notes.md"))
    await waitFor(() =>
      expect(screen.getByTestId("editor-status-label").textContent).toBe("notes.md"),
    )
    expect(screen.getByTestId("markdown-mode-toggle")).toBeTruthy()

    fireEvent.click(byPath("cli.ts"))
    await waitFor(() =>
      expect(screen.getByTestId("editor-status-label").textContent).toBe("cli.ts"),
    )
    expect(screen.getAllByTestId("editor-status-bar")).toHaveLength(1)
    expect(screen.queryByTestId("markdown-mode-toggle")).toBeNull()
  })

  test("Markdown opens in Render and toggles to raw Source", async () => {
    renderPanel(baseHandlers("notes.md"))
    const note = (await screen.findAllByTestId("file-tree-file")).find(
      (file) => file.getAttribute("data-rel-path") === "notes.md",
    )
    fireEvent.click(note as HTMLElement)
    await screen.findByTestId("editor-buffer")

    expect(
      (await screen.findByRole("button", { name: "Render Markdown" })).getAttribute("aria-pressed"),
    ).toBe("true")
    expect(screen.getByTestId("buffer-markdown-mode").textContent).toBe("render")
    expect(screen.getByTestId("buffer-project-entries").textContent).toBe("")

    fireEvent.click(screen.getByRole("button", { name: "Source Markdown" }))
    expect(screen.getByTestId("buffer-markdown-mode").textContent).toBe("source")
    expect(
      screen.getByRole("button", { name: "Source Markdown" }).getAttribute("aria-pressed"),
    ).toBe("true")
  })

  test("editing marks the tab dirty; ⌘S writes it and clears the dirty state", async () => {
    renderPanel()
    await openFile()

    fireEvent.click(screen.getByTestId("buffer-type"))
    await waitFor(() => expect(screen.getByTestId("central-tab-dirty")).toBeTruthy())

    fireEvent.click(screen.getByTestId("buffer-save"))
    await waitFor(() => expect(written).toHaveLength(1))
    expect(written[0]).toEqual({ relPath: "main.py", content: "print('hi')\n EDIT" })
    await waitFor(() => expect(screen.queryByTestId("central-tab-dirty")).toBeNull())
  })

  test("an external change to a CLEAN buffer reloads without disabled diagnostics", async () => {
    vi.useFakeTimers()
    try {
      renderPanel()
      await vi.waitFor(() => expect(screen.queryByTestId("file-tree-file")).toBeTruthy())
      fireEvent.click(screen.getByTestId("file-tree-file"))
      await vi.waitFor(() => expect(screen.queryByTestId("editor-buffer")).toBeTruthy())
      expect(screen.getByTestId("buffer-doc").textContent).toBe("print('hi')\n")

      // Agent/git rewrites the file on disk.
      diskContent = "print('reloaded')\n"
      diskStat = { exists: true, mtimeMs: 5000, size: diskContent.length }
      await vi.advanceTimersByTimeAsync(2_000)

      await vi.waitFor(() =>
        expect(screen.getByTestId("buffer-doc").textContent).toBe("print('reloaded')\n"),
      )
      expect(screen.queryByTestId("editor-external-warning")).toBeNull()
      expect(screen.queryByTestId("central-tab-dirty")).toBeNull()
      expect(checkCalls).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  test("an external change to a DIRTY buffer warns instead of clobbering", async () => {
    vi.useFakeTimers()
    try {
      renderPanel()
      await vi.waitFor(() => expect(screen.queryByTestId("file-tree-file")).toBeTruthy())
      fireEvent.click(screen.getByTestId("file-tree-file"))
      await vi.waitFor(() => expect(screen.queryByTestId("editor-buffer")).toBeTruthy())

      fireEvent.click(screen.getByTestId("buffer-type"))
      await vi.waitFor(() => expect(screen.queryByTestId("central-tab-dirty")).toBeTruthy())

      diskContent = "print('from agent')\n"
      diskStat = { exists: true, mtimeMs: 9000, size: diskContent.length }
      await vi.advanceTimersByTimeAsync(2_000)

      await vi.waitFor(() => expect(screen.queryByTestId("editor-external-warning")).toBeTruthy())
      // The user's edit is preserved (no clobber) and stays dirty.
      expect(screen.getByTestId("buffer-doc").textContent).toBe("print('hi')\n")
      expect(screen.getByTestId("central-tab-dirty")).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  test("Python diagnostics default off and the lower-right status enables them accessibly", async () => {
    const onUpdate = vi.fn()
    renderPanel(baseHandlers("main.py"), DEFAULT_SETTINGS, onUpdate)
    await openFile()

    expect(checkCalls).toHaveLength(0)
    expect(lastBufferProps.diagnostics).toBeUndefined()
    const toggle = screen.getByTestId("editor-diagnostics-toggle")
    expect(toggle.getAttribute("aria-pressed")).toBe("false")
    expect(toggle.getAttribute("aria-label")).toBe("Turn Python type checking on")
    expect(toggle.textContent).toBe("Type check: Off")

    fireEvent.click(toggle)
    expect(onUpdate).toHaveBeenCalledWith({ diagnosticsEnabled: true })
  })

  test("an enabled Python file surfaces diagnostics in the status bar and the buffer", async () => {
    renderPanel(baseHandlers("main.py"), { ...DEFAULT_SETTINGS, diagnosticsEnabled: true })
    await openFile()

    await waitFor(() => expect(checkCalls.length).toBeGreaterThan(0))
    expect(checkCalls[0]).toEqual({ relPath: "main.py", typeChecker: "ty", lint: true })
    await waitFor(() => expect(screen.getByTestId("editor-diagnostics-warnings")).toBeTruthy())
    expect(screen.getByTestId("editor-diagnostics-warnings").textContent).toContain("1")
    await waitFor(() => expect(lastBufferProps.diagnostics).toBeTypeOf("function"))
  })

  test("enabling diagnostics checks the Python file that is already open", async () => {
    renderStatefulPanel(baseHandlers("main.py"), DEFAULT_SETTINGS)
    await openFile()
    expect(checkCalls).toHaveLength(0)

    fireEvent.click(screen.getByTestId("editor-diagnostics-toggle"))

    await waitFor(() => expect(checkCalls).toHaveLength(1))
    expect(screen.getByTestId("editor-diagnostics-toggle").getAttribute("aria-pressed")).toBe(
      "true",
    )
    await waitFor(() => expect(lastBufferProps.diagnostics).toBeTypeOf("function"))
  })

  test("turning diagnostics off clears stale results and gates later save checks", async () => {
    renderStatefulPanel(baseHandlers("main.py"), {
      ...DEFAULT_SETTINGS,
      diagnosticsEnabled: true,
    })
    await openFile()
    await waitFor(() => expect(checkCalls).toHaveLength(1))
    await waitFor(() => expect(lastBufferProps.diagnostics).toBeTypeOf("function"))

    fireEvent.click(screen.getByTestId("editor-diagnostics-toggle"))

    await waitFor(() =>
      expect(screen.getByTestId("editor-diagnostics-toggle").getAttribute("aria-pressed")).toBe(
        "false",
      ),
    )
    await waitFor(() => expect(lastBufferProps.diagnostics).toBeUndefined())
    expect(screen.queryByTestId("editor-diagnostics-warnings")).toBeNull()

    fireEvent.click(screen.getByTestId("buffer-type"))
    fireEvent.click(screen.getByTestId("buffer-save"))
    await waitFor(() => expect(written).toHaveLength(1))
    expect(checkCalls).toHaveLength(1)
  })

  test("a diagnostics response finishing after disablement is ignored", async () => {
    let finishCheck: ((value: typeof checkResult) => void) | undefined
    const pendingCheck = new Promise<typeof checkResult>((resolve) => {
      finishCheck = resolve
    })
    renderStatefulPanel(
      baseHandlers("main.py", {
        "diagnostics.check": (input) => {
          const { relPath, typeChecker, lint } = input as {
            relPath: string
            typeChecker: string
            lint: boolean
          }
          checkCalls.push({ relPath, typeChecker, lint })
          return pendingCheck
        },
      }),
      { ...DEFAULT_SETTINGS, diagnosticsEnabled: true },
    )
    await openFile()
    await waitFor(() => expect(checkCalls).toHaveLength(1))

    fireEvent.click(screen.getByTestId("editor-diagnostics-toggle"))
    await waitFor(() =>
      expect(screen.getByTestId("editor-diagnostics-toggle").getAttribute("aria-pressed")).toBe(
        "false",
      ),
    )
    finishCheck?.(checkResult)

    await waitFor(() => expect(lastBufferProps.diagnostics).toBeUndefined())
    expect(screen.queryByTestId("editor-diagnostics-warnings")).toBeNull()
  })

  test("an old pre-disable response cannot overwrite a newer post-enable response", async () => {
    const pendingChecks: Array<(value: typeof checkResult) => void> = []
    renderStatefulPanel(
      baseHandlers("main.py", {
        "diagnostics.check": (input) => {
          const { relPath, typeChecker, lint } = input as {
            relPath: string
            typeChecker: string
            lint: boolean
          }
          checkCalls.push({ relPath, typeChecker, lint })
          return new Promise<typeof checkResult>((resolve) => pendingChecks.push(resolve))
        },
      }),
      { ...DEFAULT_SETTINGS, diagnosticsEnabled: true },
    )
    await openFile()
    await waitFor(() => expect(pendingChecks).toHaveLength(1))

    fireEvent.click(screen.getByTestId("editor-diagnostics-toggle"))
    await waitFor(() =>
      expect(screen.getByTestId("editor-diagnostics-toggle").getAttribute("aria-pressed")).toBe(
        "false",
      ),
    )
    fireEvent.click(screen.getByTestId("editor-diagnostics-toggle"))
    await waitFor(() => expect(pendingChecks).toHaveLength(2))

    const oldResult = {
      ...checkResult,
      diagnostics: [{ ...PY_DIAGNOSTIC, message: "old pre-disable result" }],
    }
    const newResult = {
      ...checkResult,
      diagnostics: [{ ...PY_DIAGNOSTIC, message: "new post-enable result" }],
    }
    await act(async () => {
      pendingChecks[1]?.(newResult)
      await Promise.resolve()
    })
    await waitFor(() => {
      const diagnostics = lastBufferProps.diagnostics?.(diskContent) as
        | Array<{ message: string }>
        | undefined
      expect(diagnostics?.[0]?.message).toBe("new post-enable result")
    })

    await act(async () => {
      pendingChecks[0]?.(oldResult)
      await Promise.resolve()
    })
    const diagnostics = lastBufferProps.diagnostics?.(diskContent) as
      | Array<{ message: string }>
      | undefined
    expect(diagnostics?.[0]?.message).toBe("new post-enable result")
  })

  test("the Python footer shows the detected environment and interpreter tooltip", async () => {
    renderPanel(baseHandlers("main.py"))
    await openFile()

    const runtime = await screen.findByTestId("editor-python-runtime")
    await waitFor(() => expect(runtime.textContent).toContain("repo-x/.venv (3.13)"))
    expect(runtime.getAttribute("title")).toBe("/workspace/.venv/bin/python")
  })

  test("the Python footer explicitly shows when no virtual environment is active", async () => {
    renderPanel(
      baseHandlers("main.py", {
        "python.resolve": () => NO_ENV_RUNTIME,
      }),
    )
    await openFile()

    const runtime = await screen.findByTestId("editor-python-runtime")
    await waitFor(() => expect(runtime.textContent).toBe("No virtual env"))
    expect(runtime.getAttribute("title")).toBe("/usr/bin/python3")
  })

  test("the detected environment is clickable and can switch to a suggested environment", async () => {
    const selectedRuntime = {
      ...ENV_RUNTIME,
      source: "selected" as const,
      displayName: "repo-x/venv (3.12)",
      interpreterPath: "/workspace/venv/bin/python",
      runStrategy: {
        ...ENV_RUNTIME.runStrategy,
        command: "/workspace/venv/bin/python",
      },
    }
    let selectedPath: string | null | undefined
    renderPanel(
      baseHandlers("main.py", {
        "python.options": () => [
          {
            path: "/workspace/venv",
            displayName: selectedRuntime.displayName,
            interpreterPath: selectedRuntime.interpreterPath,
          },
        ],
        "python.select": (input) => {
          selectedPath = (input as { path: string | null }).path
          return selectedRuntime
        },
      }),
    )
    await openFile()

    fireEvent.click(await screen.findByTestId("editor-python-runtime"))
    const optionLabel = await screen.findByText("repo-x/venv (3.12)")
    fireEvent.click(optionLabel.closest("button") as HTMLButtonElement)

    await waitFor(() => expect(selectedPath).toBe("/workspace/venv"))
    await waitFor(() =>
      expect(screen.getByTestId("editor-python-runtime").textContent).toContain(
        "repo-x/venv (3.12)",
      ),
    )
  })

  test("the environment menu keeps project choices before clearly labelled manager globals", async () => {
    renderPanel(
      baseHandlers("main.py", {
        "python.options": () => [
          {
            path: "/workspace/.venv",
            displayName: "repo-x/.venv (3.13)",
            interpreterPath: "/workspace/.venv/bin/python",
          },
          {
            path: "/global/conda/envs/research",
            displayName: "Conda · research (3.12)",
            interpreterPath: "/global/conda/envs/research/bin/python",
          },
        ],
      }),
    )
    await openFile()

    fireEvent.click(await screen.findByTestId("editor-python-runtime"))
    const menu = await screen.findByRole("menu", { name: "Python environment" })
    const items = Array.from(menu.querySelectorAll('[role="menuitem"]')).map(
      (item) => item.textContent,
    )

    expect(items[0]).toContain("repo-x/.venv (3.13)")
    expect(items[1]).toContain("Conda · research (3.12)")
    expect(items).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Choose environment folder…"),
        expect.stringContaining("Choose Python interpreter…"),
      ]),
    )
  })

  test("the missing-environment state can manually choose an interpreter", async () => {
    const manualRuntime = {
      ...ENV_RUNTIME,
      source: "selected" as const,
      displayName: "research",
      interpreterPath: "/shared/conda/research/bin/python",
      runStrategy: {
        ...ENV_RUNTIME.runStrategy,
        command: "/shared/conda/research/bin/python",
      },
    }
    let selectedPath: string | null | undefined
    renderPanel(
      baseHandlers("main.py", {
        "python.resolve": () => NO_ENV_RUNTIME,
        "python.options": () => [],
        "system.pickFile": () => "/shared/conda/research/bin/python",
        "python.select": (input) => {
          selectedPath = (input as { path: string | null }).path
          return manualRuntime
        },
      }),
    )
    await openFile()

    fireEvent.click(await screen.findByTestId("editor-python-runtime"))
    fireEvent.click(await screen.findByRole("menuitem", { name: "Choose Python interpreter…" }))

    await waitFor(() => expect(selectedPath).toBe("/shared/conda/research/bin/python"))
    await waitFor(() =>
      expect(screen.getByTestId("editor-python-runtime").textContent).toContain("research"),
    )
  })

  test("a failed manual selection stays open with a visible error", async () => {
    renderPanel(
      baseHandlers("main.py", {
        "python.resolve": () => NO_ENV_RUNTIME,
        "python.options": () => [],
        "system.pickFile": () => "/broken/bin/python",
        "python.select": () => {
          throw new Error("not a working Python interpreter")
        },
      }),
    )
    await openFile()

    fireEvent.click(await screen.findByTestId("editor-python-runtime"))
    fireEvent.click(await screen.findByRole("menuitem", { name: "Choose Python interpreter…" }))

    const error = await screen.findByTestId("python-environment-selection-error")
    expect(error.textContent).toContain("not a working Python interpreter")
    expect(screen.getByRole("menu", { name: "Python environment" })).toBeTruthy()
  })

  test("a newly created local environment is noticed while the Python file stays active", async () => {
    vi.useFakeTimers()
    let fullResolveCalls = 0
    let localResolveCalls = 0
    try {
      renderPanel(
        baseHandlers("main.py", {
          "python.resolve": () => {
            fullResolveCalls++
            return NO_ENV_RUNTIME
          },
          "python.resolveLocal": () => {
            localResolveCalls++
            return ENV_RUNTIME
          },
        }),
      )
      await vi.waitFor(() => expect(screen.queryByTestId("file-tree-file")).toBeTruthy())
      fireEvent.click(screen.getByTestId("file-tree-file"))
      await vi.waitFor(() =>
        expect(screen.queryByTestId("editor-python-runtime")?.textContent).toContain(
          "No virtual env",
        ),
      )

      await vi.advanceTimersByTimeAsync(3_100)

      await vi.waitFor(
        () =>
          expect(screen.getByTestId("editor-python-runtime").textContent).toContain(
            "repo-x/.venv (3.13)",
          ),
        { timeout: 3_000 },
      )
      expect(fullResolveCalls).toBe(1)
      expect(localResolveCalls).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  test("returning to Python editing after a non-Python file rechecks the environment", async () => {
    let resolveCalls = 0
    renderPanel(
      baseHandlers("main.py", {
        "files.tree": () => [
          { name: "main.py", relPath: "main.py", kind: "file" as const },
          { name: "notes.txt", relPath: "notes.txt", kind: "file" as const },
        ],
        "python.resolve": () => {
          resolveCalls++
          return resolveCalls === 1
            ? ENV_RUNTIME
            : {
                ...ENV_RUNTIME,
                displayName: "refreshed-env",
                interpreterPath: "/workspace/refreshed-env/bin/python",
                runStrategy: {
                  ...ENV_RUNTIME.runStrategy,
                  command: "/workspace/refreshed-env/bin/python",
                },
              }
        },
      }),
    )

    const files = await screen.findAllByTestId("file-tree-file")
    const pythonFile = files.find((file) => file.getAttribute("data-rel-path") === "main.py")
    const textFile = files.find((file) => file.getAttribute("data-rel-path") === "notes.txt")
    expect(pythonFile).toBeTruthy()
    expect(textFile).toBeTruthy()

    fireEvent.click(pythonFile as HTMLElement)
    await waitFor(() => expect(resolveCalls).toBe(1))
    fireEvent.click(textFile as HTMLElement)
    await waitFor(() => expect(visibleBufferPath()).toBe("notes.txt"))
    expect(visibleByTestId("editor-python-runtime")).toHaveLength(0)

    const pythonTab = screen
      .getAllByTestId("central-tab")
      .find((tab) => within(tab).queryByRole("button", { name: "main.py" }))
    fireEvent.click(within(pythonTab as HTMLElement).getByRole("button", { name: "main.py" }))

    await waitFor(() => expect(resolveCalls).toBe(2))
    await waitFor(() =>
      expect(visibleByTestId("editor-python-runtime")[0]?.textContent).toBe("refreshed-env"),
    )
  })

  test("a non-Python file gets no diagnostics check and no diagnostics source", async () => {
    renderPanel(baseHandlers("notes.txt"))
    await openFile()

    await waitFor(() => expect(screen.getByTestId("buffer-path").textContent).toBe("notes.txt"))
    expect(checkCalls).toHaveLength(0)
    expect(screen.queryByTestId("editor-diagnostics-warnings")).toBeNull()
    expect(lastBufferProps.diagnostics).toBeUndefined()
  })

  test("Run Python is visible only for the focused Python editor", async () => {
    renderPanel(baseHandlers("notes.txt"))
    await openFile()
    expect(screen.queryByTestId("central-run-python")).toBeNull()
    expect(screen.queryByTestId("buffer-run")).toBeNull()
  })

  test("the focused Python editor exposes Run Python and its Mod+Enter callback", async () => {
    renderPanel(baseHandlers("main.py"))
    await openFile()

    expect(screen.getByTestId("central-run-python")).toBeTruthy()
    expect(screen.getByTestId("buffer-run")).toBeTruthy()
    expect(lastBufferProps.onRun).toBeTypeOf("function")
  })

  test("Run Python saves, formats, then launches and selects a new terminal tab", async () => {
    const calls: string[] = []
    renderPanel(
      baseHandlers("main.py", {
        "files.write": (input) => {
          calls.push("save")
          const { relPath, content } = input as { relPath: string; content: string }
          written.push({ relPath, content })
          return { bytes: content.length, baseline: diskStat, matchesWrittenContent: true }
        },
        "diagnostics.format": () => {
          calls.push("format")
          return { toolsAvailable: true, changed: false, missing: [] }
        },
        "python.runFile": (input) => {
          calls.push("run")
          expect(input).toEqual({
            workspaceId: "ws-1",
            relPath: "main.py",
            cols: 80,
            rows: 24,
          })
          return { sessionId: "python-run-terminal", runtime: ENV_RUNTIME }
        },
      }),
      { ...DEFAULT_SETTINGS, formatOnSave: true },
    )
    await openFile()

    // The fake editor's run control invokes the public onRun prop used by the
    // focused CodeMirror buffer's Mod+Enter keymap.
    fireEvent.click(screen.getByTestId("buffer-run"))

    await waitFor(() => expect(calls).toEqual(["save", "format", "run"]))
    const terminal = await screen.findByTestId("terminal")
    expect(terminal.getAttribute("data-session-id")).toBe("python-run-terminal")
    const runTab = screen
      .getAllByTestId("central-tab")
      .find((tab) => tab.getAttribute("data-tab-kind") === "terminal")
    expect(runTab).toBeTruthy()
    expect(runTab?.getAttribute("data-active")).toBe("true")
    expect(runTab?.textContent).toContain("Run main.py")
  })

  test("the below-editor default opens the run output as its own tab below the file", async () => {
    renderPanel(baseHandlers("main.py"), {
      ...DEFAULT_SETTINGS,
      pythonRunDestination: "below-editor",
    })
    await openFile()
    fireEvent.click(screen.getByTestId("buffer-run"))

    const region = await screen.findByTestId("editor-run-terminal")
    expect(within(region).getByTestId("terminal").getAttribute("data-session-id")).toBe(
      "python-term-1",
    )
    expect(screen.queryByTestId("central-session")).toBeNull()
    const runTab = screen
      .getAllByTestId("central-tab")
      .find((tab) => tab.getAttribute("data-tab-kind") === "terminal")
    expect(runTab?.textContent).toContain("Run main.py")
    // The run tab sits in its own split, so the file's editor stays mounted.
    expect(screen.getByTestId("buffer-path").textContent).toBe("main.py")
    expect(region.contains(screen.getByTestId("buffer-path"))).toBe(false)
    // No fixed in-editor region controls any more.
    expect(screen.queryByTestId("editor-run-terminal-resize")).toBeNull()
    expect(screen.queryByTestId("editor-run-terminal-collapse")).toBeNull()
  })

  /** Focusing the Run tab sticks: the status bar names it and later renders keep it focused. */
  test("the Run tab keeps focus when selected", async () => {
    renderPanel(baseHandlers("main.py"), {
      ...DEFAULT_SETTINGS,
      pythonRunDestination: "below-editor",
    })
    await openFile()
    fireEvent.click(screen.getByTestId("buffer-run"))
    await screen.findByTestId("editor-run-terminal")
    const runTab = screen
      .getAllByTestId("central-tab")
      .find((tab) => tab.textContent?.includes("Run main.py")) as HTMLElement

    fireEvent.click(within(runTab).getByTestId("central-tab-select"))

    await waitFor(() =>
      expect(screen.getByTestId("editor-status-label").textContent).toBe("Run main.py"),
    )
    // A later render must not pull focus back to the file.
    fireEvent.click(screen.getByTestId("central-add-menu"))
    expect(screen.getByTestId("editor-status-label").textContent).toBe("Run main.py")
  })

  test("the below-editor region survives switching between file tabs", async () => {
    renderPanel(
      baseHandlers("main.py", {
        "files.tree": () => [
          { name: "main.py", relPath: "main.py", kind: "file" as const },
          { name: "other.py", relPath: "other.py", kind: "file" as const },
        ],
      }),
      { ...DEFAULT_SETTINGS, pythonRunDestination: "below-editor" },
    )
    fireEvent.click(
      (await screen.findAllByTestId("file-tree-file")).find(
        (entry) => entry.getAttribute("data-rel-path") === "main.py",
      ) as HTMLElement,
    )
    await waitFor(() => expect(visibleBufferPath()).toBe("main.py"))
    fireEvent.click(screen.getByTestId("buffer-run"))
    await screen.findByTestId("editor-run-terminal")

    fireEvent.click(
      screen
        .getAllByTestId("file-tree-file")
        .find((entry) => entry.getAttribute("data-rel-path") === "other.py") as HTMLElement,
    )
    await waitFor(() => expect(visibleBufferPath()).toBe("other.py"))
    expect(getComputedStyle(screen.getByTestId("editor-run-terminal")).visibility).not.toBe(
      "hidden",
    )
    expect(screen.getByTestId("terminal").getAttribute("data-session-id")).toBe("python-term-1")
  })

  test("subsequent below-editor runs replace the session in the same tab and closing the tab kills it", async () => {
    let run = 0
    const killed: string[] = []
    renderPanel(
      baseHandlers("main.py", {
        "python.runFile": () => ({
          sessionId: `python-below-${++run}`,
          runtime: ENV_RUNTIME,
        }),
        "terminal.kill": (input) => {
          killed.push((input as { sessionId: string }).sessionId)
          return { ok: true }
        },
      }),
      { ...DEFAULT_SETTINGS, pythonRunDestination: "below-editor" },
    )
    await openFile()

    fireEvent.click(screen.getByTestId("buffer-run"))
    await waitFor(() =>
      expect(screen.getByTestId("terminal").getAttribute("data-session-id")).toBe("python-below-1"),
    )
    fireEvent.click(screen.getByTestId("buffer-run"))
    await waitFor(() =>
      expect(screen.getByTestId("terminal").getAttribute("data-session-id")).toBe("python-below-2"),
    )
    expect(screen.getAllByTestId("editor-run-terminal")).toHaveLength(1)
    expect(killed).toContain("python-below-1")

    const runTab = screen
      .getAllByTestId("central-tab")
      .find((tab) => tab.getAttribute("data-tab-kind") === "terminal") as HTMLElement
    fireEvent.click(within(runTab).getByTestId("central-tab-close"))
    await waitFor(() => expect(screen.queryByTestId("editor-run-terminal")).toBeNull())
    expect(killed).toContain("python-below-2")
  })

  test("a failed save aborts Run Python and surfaces the save error", async () => {
    let runCalls = 0
    renderPanel(
      baseHandlers("main.py", {
        "files.write": async () => {
          throw new Error("disk is read-only")
        },
        "python.runFile": () => {
          runCalls++
          return { sessionId: "must-not-launch", runtime: ENV_RUNTIME }
        },
      }),
    )
    await openFile()

    fireEvent.click(screen.getByTestId("central-run-python"))

    await waitFor(() => expect(screen.getByTestId("editor-error")).toBeTruthy())
    expect(screen.getByTestId("editor-error").textContent).toContain("disk is read-only")
    expect(runCalls).toBe(0)
    expect(screen.queryByTestId("terminal")).toBeNull()
  })

  test("the graceful tooling-missing path shows an install hint, not errors", async () => {
    checkResult = { diagnostics: [], toolsAvailable: false, missing: ["ty", "ruff"] }
    renderPanel(baseHandlers("main.py"), { ...DEFAULT_SETTINGS, diagnosticsEnabled: true })
    await openFile()

    await waitFor(() => expect(screen.getByTestId("editor-tools-missing")).toBeTruthy())
    expect(screen.queryByTestId("editor-diagnostics-errors")).toBeNull()
    expect(screen.getByTestId("editor-tools-missing").textContent).toContain("install uv")
  })

  test("a re-check fires after a successful save, and the type-checker setting flows through", async () => {
    renderPanel(baseHandlers("main.py"), {
      ...DEFAULT_SETTINGS,
      diagnosticsEnabled: true,
      typeChecker: "pyrefly",
    })
    await openFile()
    await waitFor(() => expect(checkCalls).toHaveLength(1))
    expect(checkCalls[0]?.typeChecker).toBe("pyrefly")

    fireEvent.click(screen.getByTestId("buffer-type"))
    fireEvent.click(screen.getByTestId("buffer-save"))
    await waitFor(() => expect(checkCalls).toHaveLength(2))
  })

  test("vim reflects the setting and passes through to the buffer", async () => {
    renderPanel(baseHandlers("main.py"), { ...DEFAULT_SETTINGS, vim: true })
    await openFile()
    expect(screen.getByTestId("buffer-vim").textContent).toBe("true")
    expect(lastBufferProps.vim).toBe(true)
  })

  test("the settings menu round-trips a patch through onUpdate", async () => {
    const onUpdate = vi.fn()
    renderPanel(baseHandlers(), DEFAULT_SETTINGS, onUpdate)

    fireEvent.click(screen.getByTestId("editor-settings"))
    fireEvent.click(screen.getByTestId("editor-settings-autosave"))
    expect(onUpdate).toHaveBeenCalledWith({ autosave: true })
  })

  test("autosave persists a dirty buffer after the debounce without ⌘S", async () => {
    vi.useFakeTimers()
    try {
      renderPanel(baseHandlers("main.py"), { ...DEFAULT_SETTINGS, autosave: true })
      await vi.waitFor(() => expect(screen.queryByTestId("file-tree-file")).toBeTruthy())
      fireEvent.click(screen.getByTestId("file-tree-file"))
      await vi.waitFor(() => expect(screen.queryByTestId("editor-buffer")).toBeTruthy())

      fireEvent.click(screen.getByTestId("buffer-type"))
      await vi.waitFor(() => expect(screen.queryByTestId("central-tab-dirty")).toBeTruthy())

      await vi.advanceTimersByTimeAsync(1_000)
      await vi.waitFor(() => expect(diskContent).toContain("EDIT"))
      await vi.waitFor(() => expect(screen.queryByTestId("central-tab-dirty")).toBeNull())
    } finally {
      vi.useRealTimers()
    }
  })

  test("format-on-save runs ruff format and reloads the buffer when it changed", async () => {
    let formatCalls = 0
    renderPanel(
      baseHandlers("main.py", {
        "diagnostics.format": () => {
          formatCalls++
          diskContent = "import os  # formatted\n"
          diskStat = { exists: true, mtimeMs: diskStat.mtimeMs + 5, size: diskContent.length }
          return { toolsAvailable: true, changed: true, missing: [] }
        },
      }),
      { ...DEFAULT_SETTINGS, formatOnSave: true },
    )
    await openFile()

    fireEvent.click(screen.getByTestId("buffer-type"))
    fireEvent.click(screen.getByTestId("buffer-save"))

    await waitFor(() => expect(formatCalls).toBe(1))
    await waitFor(() => expect(screen.getByTestId("buffer-doc").textContent).toContain("formatted"))
  })
})

test("Python Run is blocked by an external conflict and shows explicit resolution actions", async () => {
  const run = vi.fn(() => ({ sessionId: "run", runtime: ENV_RUNTIME }))
  renderPanel(baseHandlers("main.py", { "python.runFile": run }))
  await openFile()
  fireEvent.click(screen.getByTestId("buffer-type"))
  diskContent = "external"
  diskStat = { exists: true, mtimeMs: 9999, size: 8 }
  fireEvent.click(screen.getByTestId("buffer-run"))
  await waitFor(() => expect(screen.getByTestId("editor-external-warning")).toBeTruthy())
  expect(run).not.toHaveBeenCalled()
  expect(written).toHaveLength(0)
  expect(await screen.findByRole("button", { name: "Overwrite disk" })).toBeTruthy()
  fireEvent.click(await screen.findByRole("button", { name: "Reload from disk" }))
  await waitFor(() => expect(screen.getByTestId("buffer-doc").textContent).toBe("external"))
  expect(screen.queryByTestId("editor-external-warning")).toBeNull()
})

test.each([
  "failed",
  "stale",
] as const)("Python Run is blocked after a %s save (mocked IPC)", async (outcome) => {
  let release!: () => void
  const boundary = new Promise<void>((resolve) => {
    release = resolve
  })
  const write = vi.fn(async () => {
    await boundary
    if (outcome === "failed") throw new Error("write failed")
    return { bytes: 12, baseline: diskStat, matchesWrittenContent: true }
  })
  const run = vi.fn(() => ({ sessionId: "run", runtime: ENV_RUNTIME }))
  renderPanel(baseHandlers("main.py", { "files.write": write, "python.runFile": run }))
  await openFile()
  fireEvent.click(screen.getByTestId("buffer-run"))
  await waitFor(() => expect(write).toHaveBeenCalled())
  if (outcome === "stale") fireEvent.click(screen.getByTestId("buffer-type"))
  await act(async () => {
    release()
    await boundary
  })
  if (outcome === "failed")
    await waitFor(() => expect(screen.getByText(/Could not save main.py/)).toBeTruthy())
  else expect(screen.getByTestId("central-tab-dirty")).toBeTruthy()
  expect(run).not.toHaveBeenCalled()
})

describe("past sessions", () => {
  test("older servers with chat view alone hide Past sessions", async () => {
    const hello = vi.fn(() => ({ capabilities: ["chat-view"] }))
    renderPanel(baseHandlers("main.py", { "server.hello": hello }))
    await waitFor(() => expect(hello).toHaveBeenCalled())
    fireEvent.click(screen.getByTestId("central-add-menu"))
    expect(screen.getByTestId("central-add-agent")).toBeTruthy()
    expect(screen.queryByTestId("central-add-past-sessions")).toBeNull()
  })

  const chat = {
    chatId: "past-1",
    projectId: "p-1",
    title: "Earlier work",
    agentId: "claude",
    agentLabel: "Claude Code",
    lastActivity: Date.now(),
    savedSize: 2048,
    items: [{ id: "a", kind: "user", text: "A saved message" }],
    running: false,
  }
  async function open(overrides: FakeHandlers) {
    renderPanel(
      baseHandlers("main.py", {
        "server.hello": () => ({ capabilities: ["past-sessions"] }),
        "chat.pastSessions": () => [chat],
        "chat.saved": () => chat,
        ...overrides,
      }),
    )
    fireEvent.click(await screen.findByTestId("central-add-past-sessions"))
    const row = await screen.findByTestId("past-chat-row")
    expect(row.textContent).toContain("2 KB")
    fireEvent.click(row)
    await screen.findByText("A saved message")
    expect(screen.queryByTestId("terminal")).toBeNull()
    expect(screen.queryByTestId("chat-input")).toBeNull()
  }

  test("an agent exit refreshes a visible list", async () => {
    let running = true
    renderPanel(
      baseHandlers("main.py", {
        "server.hello": () => ({ capabilities: ["past-sessions"] }),
        "chat.pastSessions": () => (running ? [] : [chat]),
      }),
      DEFAULT_SETTINGS,
      undefined,
      { kind: "agent", sessionId: "live-1", label: chat.agentLabel, wsKind: "branch" },
    )
    fireEvent.click(await screen.findByTestId("central-add-past-sessions"))
    expect(await screen.findByText("No past sessions.")).toBeTruthy()
    running = false
    fireEvent.click(screen.getByTestId("end-session"))
    expect((await screen.findByTestId("past-chat-row")).textContent).toContain(chat.title)
  })

  test("reopening the active list shows a session that just ended", async () => {
    let running = true
    renderPanel(
      baseHandlers("main.py", {
        "server.hello": () => ({ capabilities: ["past-sessions"] }),
        "chat.pastSessions": () => (running ? [] : [chat]),
      }),
    )
    const showList = async () => {
      fireEvent.click(await screen.findByTestId("central-add-past-sessions"))
    }
    await showList()
    expect(await screen.findByText("No past sessions.")).toBeTruthy()
    running = false
    await showList()
    expect((await screen.findByTestId("past-chat-row")).textContent).toContain(chat.title)
    expect(screen.getAllByTestId("central-tab")).toHaveLength(1)
  })

  test("continue checks again before switching from resume to a new session", async () => {
    const resume = vi
      .fn()
      .mockReturnValueOnce({ status: "confirm", mode: "resume" })
      .mockReturnValueOnce({ status: "confirm", mode: "new" })
      .mockReturnValue({ status: "started", sessionId: "live-1", kind: "branch" })
    await open({ "chat.continueSaved": resume })
    fireEvent.click(screen.getByTestId("past-chat-continue"))
    expect((await screen.findByTestId("past-chat-dialog")).textContent).toContain("outside PI Lab")
    fireEvent.click(screen.getByTestId("past-chat-confirm"))
    await waitFor(() =>
      expect(screen.getByTestId("past-chat-dialog").textContent).toContain("new session"),
    )
    expect(screen.queryByTestId("terminal")).toBeNull()
    fireEvent.click(screen.getByTestId("past-chat-confirm"))
    expect((await screen.findByTestId("terminal")).dataset.sessionId).toBe("live-1")
    expect(resume.mock.calls[2]?.[0]).toMatchObject({
      chatId: chat.chatId,
      confirm: true,
      confirmedMode: "new",
      launchId: expect.any(String),
    })
  })

  test("cancel keeps the saved copy, delete returns to the list", async () => {
    const remove = vi.fn()
    await open({
      "chat.deleteSaved": remove,
      "chat.pastSessions": () => (remove.mock.calls.length ? [] : [chat]),
    })
    fireEvent.click(screen.getByTestId("past-chat-delete"))
    fireEvent.click(within(screen.getByTestId("past-chat-dialog")).getByText("Cancel"))
    expect(remove).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("past-chat-delete"))
    fireEvent.click(screen.getByTestId("past-chat-confirm"))
    await waitFor(() => expect(screen.queryByTestId("saved-chat")).toBeNull())
    expect(remove.mock.calls[0]?.[0]).toEqual({ chatId: chat.chatId })
    expect(await screen.findByText("No past sessions.")).toBeTruthy()
  })

  test("continue attaches a running session without asking to start another one", async () => {
    const resume = vi.fn().mockReturnValue({ status: "live", sessionId: "live-1", kind: "branch" })
    await open({ "chat.continueSaved": resume, "chat.saved": () => ({ ...chat, running: true }) })
    expect((screen.getByTestId("past-chat-delete") as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByTestId("past-chat-continue"))
    expect((await screen.findByTestId("terminal")).dataset.sessionId).toBe("live-1")
    expect(screen.queryByTestId("past-chat-dialog")).toBeNull()
    expect(resume).toHaveBeenCalledTimes(1)
  })
})

describe("chat search", () => {
  const hit = {
    title: "Run tests",
    chatId: "c1",
    projectId: "p-1",
    projectName: "Sample",
    agentId: "codex",
    agentLabel: "Codex",
    itemId: "step",
    at: 1234,
    kind: "tool-call",
    snippet: "echo testing",
  }
  async function open(search: FakeHandlers[string], commandSummary?: string) {
    renderPanel(
      baseHandlers("main.py", {
        "server.hello": () => ({ capabilities: ["past-sessions", "chat-search"] }),
        "chat.pastSessions": () => [],
        "chat.search": search,
        "chat.saved": () => ({
          ...hit,
          running: false,
          items: [
            { kind: "user", id: "intro", text: "Introduction", at: 100 },
            {
              kind: "work",
              id: "group",
              workedMs: 100,
              steps: [
                {
                  kind: "tool",
                  id: "step",
                  summary: commandSummary ?? "echo testing",
                  result: "output",
                },
              ],
            },
          ],
        }),
      }),
    )
    fireEvent.click(await screen.findByTestId("central-add-past-sessions"))
    return screen.findByTestId("chat-search-input")
  }

  test("search scopes the request, opens the exact command again and never starts a terminal", async () => {
    const search = vi.fn((_input: unknown) => [hit])
    const input = await open(search)
    fireEvent.change(input, { target: { value: "testing" } })
    fireEvent.click(await screen.findByTestId("chat-search-hit"))
    expect(search.mock.calls[0]?.[0]).toMatchObject({ query: "testing", projectId: "p-1" })
    await waitFor(() =>
      expect(
        screen.getByTestId("saved-chat").querySelector('[data-chat-match="true"]')?.textContent,
      ).toContain("echo testing"),
    )
    expect(within(screen.getByTestId("chat-work")).getAllByText("echo testing")).toHaveLength(1)
    fireEvent.click(await within(screen.getByTestId("chat-work")).findByRole("button"))
    expect(screen.queryByText("echo testing")).toBeNull()
    fireEvent.click(screen.getByText("Past sessions", { selector: "button span" }))
    fireEvent.click(await screen.findByTestId("chat-search-hit"))
    await waitFor(() =>
      expect(
        screen.getByTestId("saved-chat").querySelector('[data-chat-match="true"]')?.textContent,
      ).toContain("echo testing"),
    )
    expect(screen.queryByTestId("terminal")).toBeNull()
    expect(screen.getAllByTestId("saved-chat")).toHaveLength(1)
  })

  test("a match beyond the command preview is visible at the selected work step", async () => {
    const summary = `shell: printf ${"a".repeat(180)}…`
    const snippet = "…aaaa && echo oldmeasurements"
    const input = await open(() => [{ ...hit, snippet }], summary)
    fireEvent.change(input, { target: { value: "oldmeasurements" } })
    fireEvent.click(await screen.findByTestId("chat-search-hit"))
    const work = await screen.findByTestId("chat-work")
    const selected = work.querySelector('[data-chat-match="true"]')
    expect(selected?.textContent).toContain(summary)
    expect(selected?.textContent).toContain(snippet)
    expect(JSON.stringify(window.localStorage)).not.toContain("oldmeasurements")
  })

  test("All projects excludes the project id and reaches an older page", async () => {
    const search = vi.fn((value: unknown) => {
      if ((value as { projectId?: string }).projectId) return []
      const offset = (value as { offset?: number }).offset ?? 0
      return Array.from({ length: offset === 0 ? 51 : 1 }, (_, i) => ({
        ...hit,
        itemId: String(i + offset),
        at: 2000 - i - offset,
        snippet: `Query ${i + offset}`,
      }))
    })
    const input = await open(search)
    fireEvent.change(input, { target: { value: "Query" } })
    expect(await screen.findByTestId("chat-search-empty")).toBeTruthy()
    fireEvent.click(screen.getByTestId("chat-search-all"))
    fireEvent.click(await screen.findByTestId("chat-search-more"))
    expect(await screen.findByText("Query 50")).toBeTruthy()
    expect(screen.getAllByTestId("chat-search-hit")).toHaveLength(51)
    expect(screen.queryByTestId("chat-search-more")).toBeNull()
    expect(search.mock.calls.at(-1)?.[0]).toMatchObject({ offset: 50, query: "Query" })
    expect(search.mock.calls.at(-1)?.[0]).not.toHaveProperty("projectId")
  })
})

const switchHandlers: FakeHandlers = {
  "chat.structuredView": () => ({
    page: { items: [], cursor: 0, reset: true },
    agentId: "codex",
    working: false,
    closed: false,
    queued: [],
    controls: { type: "controls", current: {} },
    goal: null,
    prompts: [],
    interrupted: [],
    error: null,
    uncertain: null,
  }),
  "settings.get": () => ({
    agents: { defaultAgentId: "claude-code" },
    editor: DEFAULT_SETTINGS,
  }),
}

test("explicit agent mode switch preserves the pane, reports busy turns, and closes the replacement", async () => {
  localStorage.setItem("pi-lab.switchChat", "true")
  localStorage.setItem("pi-lab.terminalChat", "true")
  const switches: string[] = []
  const killed: string[] = []
  renderPanel(
    baseHandlers("main.py", {
      "server.hello": () => ({ capabilities: ["structured-chat", "chat-view"] }),
      ...switchHandlers,
      "chat.switchMode": async (input) => {
        switches.push((input as { sessionId: string }).sessionId)
        if (switches.length === 1) throw new Error("Switch when the agent is idle.")
        return { sessionId: switches.length === 2 ? "structured:replacement" : "resumed-terminal" }
      },

      "terminal.kill": (input) => {
        killed.push((input as { sessionId: string }).sessionId)
        return { ok: true }
      },
    }),
    DEFAULT_SETTINGS,
    () => {},
    { kind: "agent", sessionId: "original", label: "Test agent", wsKind: "branch" },
  )
  const switchToChat = await screen.findByRole("button", { name: "Switch to structured chat" })
  expect(screen.getByTestId("session-view-chat")).toBeTruthy()
  expect(switches).toEqual([])
  fireEvent.click(switchToChat)
  expect(await screen.findByText("Switch when the agent is idle.")).toBeTruthy()
  expect(screen.getByTestId("terminal").getAttribute("data-session-id")).toBe("original")
  fireEvent.click(switchToChat)
  await screen.findByTestId("chat-input")
  expect(screen.queryByTestId("terminal")).toBeNull()
  expect(screen.getAllByTestId("central-tab")).toHaveLength(1)
  expect(screen.getByTestId("central-tab").textContent).toContain("Test agent")
  expect(screen.getByTestId("session-restore-outcome").getAttribute("data-outcome")).toBe("resumed")
  fireEvent.click(screen.getByRole("button", { name: "Switch to terminal mode" }))
  expect((await screen.findByTestId("terminal")).getAttribute("data-session-id")).toBe(
    "resumed-terminal",
  )
  expect(switches).toEqual(["original", "original", "structured:replacement"])
  expect(killed).toEqual([])
  expect(pressCmdW()).toBe(true)
  fireEvent.click(
    within(await screen.findByTestId("close-session-prompt")).getByRole("button", {
      name: "Stop agent",
    }),
  )
  await waitFor(() => expect(killed).toEqual(["resumed-terminal"]))
})

test("explicit agent mode switch restores a task pane without launch settings through its server mapping", async () => {
  const restored = vi.fn(() => ({
    outcome: "resumed",
    sessionId: "resumed-terminal",
    kind: "branch",
  }))
  renderPanel(
    baseHandlers("main.py", {
      "server.hello": () => ({ capabilities: ["agent-resume", "structured-chat"] }),
      "sessions.restored": restored,
      ...switchHandlers,
    }),
    DEFAULT_SETTINGS,
    () => {},
    undefined,
    undefined,
    undefined,
    {
      buffers: [],
      activeRelPath: null,
      sessions: [
        {
          id: "pane-1",
          kind: "agent",
          sessionId: "structured:original",
          label: "Task agent",
          wsKind: "branch",
        },
      ],
      active: { type: "session", id: "pane-1" },
      belowEditorRun: null,
    },
  )
  expect((await screen.findByTestId("terminal")).getAttribute("data-session-id")).toBe(
    "resumed-terminal",
  )
  expect(restored).toHaveBeenCalledWith({ sessionId: "structured:original" })
  expect(launchedAgents).toEqual([])
})

test("explicit agent mode switch closes an unclaimed replacement if the pane closes mid-switch", async () => {
  const killed: string[] = []
  localStorage.setItem("pi-lab.switchChat", "true")
  let finish!: (value: { sessionId: string }) => void
  const result = new Promise<{ sessionId: string }>((resolve) => {
    finish = resolve
  })
  renderPanel(
    baseHandlers("main.py", {
      ...switchHandlers,
      "server.hello": () => ({ capabilities: ["structured-chat"] }),
      "chat.switchMode": () => result,
      "terminal.kill": (input) => {
        killed.push((input as { sessionId: string }).sessionId)
        return { ok: true }
      },
    }),
    DEFAULT_SETTINGS,
    () => {},
    { kind: "agent", sessionId: "original", label: "Test agent", wsKind: "branch" },
  )
  fireEvent.click(await screen.findByText("Switch to structured chat"))
  expect(pressCmdW()).toBe(true)
  fireEvent.click(
    within(await screen.findByTestId("close-session-prompt")).getByRole("button", {
      name: "Stop agent",
    }),
  )
  await screen.findByTestId("central-launcher")
  finish({ sessionId: "structured:replacement" })
  await waitFor(() => expect(killed).toContain("structured:replacement"))
  expect(screen.queryByTestId("central-session")).toBeNull()
})

test("a file tab refuses to rename unsaved changes and reopens a saved file under its new name", async () => {
  const rename = vi.fn(() => ({ relPath: "next.py" }))
  renderPanel(baseHandlers("main.py", { "files.rename": rename }))
  await openFile()
  const label = () => within(screen.getByTestId("central-tab-select")).getByText("main.py")
  fireEvent.click(screen.getByTestId("buffer-type"))
  fireEvent.click(label())
  expect(screen.getByTestId("file-name-error").textContent).toContain("Save your changes")
  fireEvent.keyDown(screen.getByLabelText("File name"), { key: "Escape" })
  expect(rename).not.toHaveBeenCalled()
  fireEvent.click(screen.getByTestId("buffer-save"))
  await waitFor(() => expect(screen.queryByTestId("central-tab-dirty")).toBeNull())
  fireEvent.click(label())
  fireEvent.change(screen.getByLabelText("File name"), { target: { value: "next.py" } })
  fireEvent.keyDown(screen.getByLabelText("File name"), { key: "Enter" })
  await waitFor(() => expect(screen.getByTestId("buffer-path").textContent).toBe("next.py"))
  expect(rename).toHaveBeenCalledTimes(1)
})

test("a slow inline rename preserves edits made after Enter", async () => {
  let finish!: (value: { relPath: string }) => void
  const rename = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  renderPanel(baseHandlers("main.py", { "files.rename": rename }))
  await openFile()
  fireEvent.click(within(screen.getByTestId("central-tab-select")).getByText("main.py"))
  const input = screen.getByLabelText("File name")
  fireEvent.change(input, { target: { value: "next.py" } })
  fireEvent.keyDown(input, { key: "Enter" })
  await waitFor(() => expect(rename).toHaveBeenCalledOnce())
  fireEvent.click(screen.getByTestId("buffer-type"))
  finish({ relPath: "next.py" })
  await waitFor(() => expect(screen.getByTestId("buffer-path").textContent).toBe("next.py"))
  expect(screen.getByTestId("central-tab-dirty")).toBeTruthy()
  expect(screen.getByTestId("buffer-doc").textContent).toContain("EDIT")
})
