import { QueryClient } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { AppProviders } from "../../../../providers/AppProviders"
import { createFakeTrpcClient, type FakeHandlers } from "../../../../test/fakeTrpcClient"
import {
  AgentsSection,
  AppearanceSection,
  CaffeineSection,
  DashboardSection,
  EditorSection,
  GeneralSection,
  NotificationsSection,
  ProjectViewSection,
  SectionsSection,
  ShortcutsSection,
} from "./SettingsSections"

/**
 * Component tests for the Settings sections (plan "Settings panel, project-view
 * rework"): the theme picker drives the existing ThemeProvider, renderer-only
 * prefs persist to localStorage, and DB-backed editor settings round-trip through
 * the `settings` router (faked over an in-memory link).
 */

function renderSection(node: React.ReactNode, handlers: FakeHandlers = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const client = createFakeTrpcClient({
    "system.fonts": () => ({ families: [], error: null }),
    "system.menuBarIcon": () => ({ visible: true, available: false }),
    ...handlers,
  })
  render(
    <AppProviders client={client} queryClient={queryClient}>
      {node}
    </AppProviders>,
  )
}

beforeEach(() => {
  window.localStorage.clear()
  document.documentElement.classList.remove("dark")
})

// Mocked: the agent Sign in window's terminal pane (the PTY is covered by the
// router tests and the end-to-end test agent-signin.spec.ts).
vi.mock("../../../../Terminal/Terminal", () => ({
  Terminal: (props: { sessionId: string }) => <span>{`run ${props.sessionId}`}</span>,
}))

describe("Settings sections", () => {
  test("Dashboard shows the default card buttons and saves a changed list", async () => {
    const saved: unknown[] = []
    renderSection(<DashboardSection />, {
      // An install that never changed the setting.
      "settings.get": () => ({ editor: {} }),
      "settings.updateEditor": (input) => {
        saved.push(input)
        return input
      },
    })
    const tasks = await screen.findByTestId("settings-card-button-tasks")
    const analysis = screen.getByTestId("settings-card-button-analysis")
    const latex = screen.getByTestId("settings-card-button-latex")
    const auto = screen.getByTestId("settings-card-button-auto-research")
    expect(screen.getByText("Project card buttons")).toBeTruthy()
    expect(tasks.getAttribute("aria-checked")).toBe("true")
    expect(analysis.getAttribute("aria-checked")).toBe("true")
    expect(latex.getAttribute("aria-checked")).toBe("true")
    expect(auto.getAttribute("aria-checked")).toBe("false")
    fireEvent.click(auto)
    await waitFor(() =>
      expect(saved).toContainEqual({
        projectCardButtons: ["tasks", "analysis", "latex", "auto-research"],
      }),
    )
  })

  test("changes interface language and switches document direction for Arabic", () => {
    renderSection(<GeneralSection />)
    const language = screen.getByTestId<HTMLSelectElement>("settings-interface-language")
    fireEvent.change(language, { target: { value: "ar" } })
    expect(window.localStorage.getItem("pi-lab.interface.language")).toBe("ar")
    expect(document.documentElement.lang).toBe("ar")
    expect(document.documentElement.dir).toBe("rtl")
    expect(screen.getByText("السلوك العام للتطبيق.")).toBeTruthy()
  })

  test("Shortcuts rejects a conflicting chord, preserves the prior binding, and stays ready to retry", async () => {
    renderSection(<ShortcutsSection />)

    expect(screen.getByTestId("shortcut-command-palette").textContent).toBe("⇧⌘P")
    expect(screen.getByTestId("shortcut-quick-open").textContent).toBe("⌘F")

    fireEvent.click(screen.getByTestId("shortcut-command-palette-rebind"))
    fireEvent.keyDown(window, { key: "f", metaKey: true })

    const conflict = await screen.findByRole("alert")
    expect(conflict.textContent).toContain("⌘F")
    expect(conflict.textContent).toContain("Quick open file")
    expect(screen.getByTestId("shortcut-command-palette").textContent).toBe("Press keys…")
    expect(window.localStorage.getItem("pi-lab.shortcuts")).not.toContain(
      '"command-palette":"Mod+f"',
    )

    fireEvent.keyDown(window, { key: "k", metaKey: true })
    await waitFor(() =>
      expect(screen.getByTestId("shortcut-command-palette").textContent).toBe("⌘K"),
    )
    expect(screen.queryByRole("alert")).toBeNull()

    fireEvent.click(screen.getByTestId("shortcut-command-palette-rebind"))
    fireEvent.keyDown(window, { key: "f", metaKey: true })
    expect(await screen.findByRole("alert")).toBeTruthy()
    fireEvent.click(screen.getByTestId("shortcut-command-palette-rebind"))

    expect(screen.getByTestId("shortcut-command-palette").textContent).toBe("⌘K")
    expect(screen.queryByRole("alert")).toBeNull()
  })

  test("Shortcuts lists the Dashboard and waiting-agent shortcuts and rebinds them", async () => {
    renderSection(<ShortcutsSection />)

    expect(screen.getByTestId("shortcut-go-to-dashboard").textContent).toBe("⌘ESCAPE")
    expect(screen.getByTestId("shortcut-next-waiting-agent").textContent).toBe("⌥TAB")
    expect(screen.getByTestId("shortcut-next-waiting-agent-in-project").textContent).toBe("⌥⇧TAB")

    fireEvent.click(screen.getByTestId("shortcut-next-waiting-agent-rebind"))
    fireEvent.keyDown(window, { key: "j", metaKey: true })
    await waitFor(() =>
      expect(screen.getByTestId("shortcut-next-waiting-agent").textContent).toBe("⌘J"),
    )
    expect(window.localStorage.getItem("pi-lab.shortcuts")).toContain(
      '"next-waiting-agent":"Mod+j"',
    )

    fireEvent.click(screen.getByTestId("shortcut-go-to-dashboard-rebind"))
    fireEvent.keyDown(window, { key: "Tab", altKey: true, shiftKey: true })
    const conflict = await screen.findByRole("alert")
    expect(conflict.textContent).toContain("Next waiting agent in project")
    fireEvent.click(screen.getByTestId("shortcut-go-to-dashboard-rebind"))

    fireEvent.click(screen.getByTestId("shortcut-next-waiting-agent-reset"))
    expect(screen.getByTestId("shortcut-next-waiting-agent").textContent).toBe("⌥TAB")
  })

  test("Shortcuts lists the new-session shortcut and saves what it opens", () => {
    renderSection(<ShortcutsSection />)

    expect(screen.getByTestId("shortcut-new-session").textContent).toBe("⌘T")
    const kind = screen.getByTestId<HTMLSelectElement>("settings-new-session-kind")
    expect(kind.value).toBe("terminal-agent")
    const chat = [...kind.options].find((option) => option.value === "chat-agent")
    expect(chat?.disabled).toBe(true)

    fireEvent.change(kind, { target: { value: "terminal" } })
    expect(window.localStorage.getItem("pi-lab.shortcuts.newSessionKind")).toBe("terminal")
    expect(kind.value).toBe("terminal")
  })

  test("Shortcuts refuses a reset when another action uses the default chord", async () => {
    renderSection(<ShortcutsSection />)

    fireEvent.click(screen.getByTestId("shortcut-command-palette-rebind"))
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    fireEvent.click(screen.getByTestId("shortcut-quick-open-rebind"))
    fireEvent.keyDown(window, { key: "p", metaKey: true, shiftKey: true })

    expect(screen.getByTestId("shortcut-command-palette").textContent).toBe("⌘K")
    expect(screen.getByTestId("shortcut-quick-open").textContent).toBe("⇧⌘P")

    fireEvent.click(screen.getByTestId("shortcut-command-palette-reset"))

    const conflict = await screen.findByRole("alert")
    expect(conflict.textContent).toContain("⇧⌘P")
    expect(conflict.textContent).toContain("Quick open file")
    expect(screen.getByTestId("shortcut-command-palette").textContent).toBe("Press keys…")

    fireEvent.click(screen.getByTestId("shortcut-command-palette-rebind"))
    expect(screen.getByTestId("shortcut-command-palette").textContent).toBe("⌘K")
  })

  test("Appearance turns the sidebar feature help box back on", () => {
    window.localStorage.setItem("pi-lab.sidebar.showFeatureHelp", "false")
    renderSection(<AppearanceSection />)
    const toggle = screen.getByTestId("settings-feature-help")
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    fireEvent.click(toggle)
    expect(window.localStorage.getItem("pi-lab.sidebar.showFeatureHelp")).toBe("true")
  })

  test("Appearance mode picker toggles the .dark class", async () => {
    renderSection(<AppearanceSection />)
    // ThemeProvider defaults to light and applies it on mount (no .dark).
    await waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(false))

    fireEvent.change(screen.getByTestId("settings-theme-mode"), { target: { value: "dark" } })
    await waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(true))
  })

  test("Appearance gallery selects and applies a named app theme", async () => {
    renderSection(<AppearanceSection />)
    expect(screen.getByTestId("settings-app-themes").querySelectorAll("button")).toHaveLength(14)
    expect(screen.getByRole("button", { name: "Default" }).getAttribute("aria-pressed")).toBe(
      "true",
    )

    fireEvent.click(screen.getByRole("button", { name: "Nord" }))
    await waitFor(() =>
      expect(document.documentElement.style.getPropertyValue("--background")).toBe("#eceff4"),
    )
    expect(screen.getByRole("button", { name: "Nord" }).getAttribute("aria-pressed")).toBe("true")
    expect(window.localStorage.getItem("pi-lab.appTheme")).toBe("nord")
  })

  test("Appearance marks dark-only themes", () => {
    renderSection(<AppearanceSection />)
    const dracula = screen.getByTestId("settings-app-theme-dracula")
    expect(dracula.textContent).toContain("Dark only")
    expect(screen.getByTestId("settings-app-theme-nord").textContent).not.toContain("Dark only")
  })

  test("Appearance accent picker applies a preset, a custom color, and Theme default", async () => {
    renderSection(<AppearanceSection />)
    const accents = screen.getByTestId("settings-app-accents")
    expect(accents.querySelectorAll("button")).toHaveLength(11)
    expect(screen.getByTestId("settings-app-accent-default").getAttribute("aria-pressed")).toBe(
      "true",
    )

    fireEvent.click(screen.getByTestId("settings-app-accent-ember"))
    await waitFor(() =>
      expect(document.documentElement.style.getPropertyValue("--panel-border")).toBe("#c4540f"),
    )
    expect(screen.getByTestId("settings-app-accent-ember").getAttribute("aria-pressed")).toBe(
      "true",
    )
    expect(window.localStorage.getItem("pi-lab.appAccent.default")).toBe("ember")

    fireEvent.change(screen.getByTestId("settings-app-accent-custom"), {
      target: { value: "#2266cc" },
    })
    await waitFor(() =>
      expect(window.localStorage.getItem("pi-lab.appAccent.default")).toBe("#2266cc"),
    )
    expect(document.documentElement.style.getPropertyValue("--panel-border")).toBe("#2266cc")

    fireEvent.click(screen.getByTestId("settings-app-accent-default"))
    await waitFor(() =>
      expect(document.documentElement.style.getPropertyValue("--panel-border")).toBe(""),
    )
  })

  test("Appearance does not expose a Caffeine animation choice", async () => {
    renderSection(<AppearanceSection />)

    expect(screen.queryByTestId("settings-caffeine-animation")).toBeNull()
    expect(screen.queryByTestId("settings-editor-font-family")).toBeNull()
  })

  test("Editor persists bounded global editor typography and resets it", async () => {
    renderSection(<EditorSection />, {
      "system.fonts": () => ({
        families: ["Avenir Next", "Menlo"],
        error: null,
      }),
    })

    const family = await screen.findByTestId<HTMLSelectElement>("settings-editor-font-family")
    expect(family.textContent).toContain("System monospace (default)")
    await waitFor(() => expect(family.textContent).toContain("Avenir Next"))

    fireEvent.change(family, { target: { value: "Avenir Next" } })
    const size = screen.getByTestId<HTMLInputElement>("settings-editor-font-size")
    fireEvent.change(size, { target: { value: "999" } })

    expect(window.localStorage.getItem("pi-lab.editor.fontFamily")).toBe("Avenir Next")
    expect(window.localStorage.getItem("pi-lab.editor.fontSize")).toBe("24")

    fireEvent.click(screen.getByTestId("settings-editor-font-reset"))
    expect(family.value).toBe("default")
    expect(size.value).toBe("14")
  })

  test("Editor shows hidden files by default and persists turning them off", async () => {
    const patches: unknown[] = []
    renderSection(<EditorSection />, {
      "settings.get": () => ({ editor: { showHiddenFiles: true } }),
      "settings.updateEditor": (input) => {
        patches.push(input)
        return null
      },
    })

    const toggle = await screen.findByRole("switch", { name: "Show hidden files" })
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"))
    fireEvent.click(toggle)
    await waitFor(() => expect(patches).toEqual([{ showHiddenFiles: false }]))
  })

  test("Editor offers MyST for the diary and the six analysis formats, and saves the choices", async () => {
    const patches: unknown[] = []
    renderSection(<EditorSection />, {
      "settings.get": () => ({ editor: { researchDiaryFormat: "md", analysisFormat: "md" } }),
      "settings.updateEditor": (input) => {
        patches.push(input)
        return null
      },
    })

    const diary = await screen.findByTestId<HTMLSelectElement>("settings-research-diary-format")
    expect([...diary.options].map((option) => option.value)).toEqual(["md", "qmd", "myst"])
    const analysis = await screen.findByTestId<HTMLSelectElement>("settings-analysis-format")
    expect(analysis.value).toBe("md")
    expect([...analysis.options].map((option) => option.textContent)).toEqual([
      "Markdown",
      "Quarto",
      "MyST Markdown",
      "HTML",
      "marimo notebook",
      "Jupyter notebook",
    ])

    fireEvent.change(diary, { target: { value: "myst" } })
    fireEvent.change(analysis, { target: { value: "ipynb" } })
    await waitFor(() =>
      expect(patches).toEqual([{ researchDiaryFormat: "myst" }, { analysisFormat: "ipynb" }]),
    )
  })

  test("Editor shows the report skill, experiment-report by default, and saves a new name", async () => {
    const patches: unknown[] = []
    renderSection(<EditorSection />, {
      "settings.get": () => ({ editor: { reportSkill: "experiment-report" } }),
      "settings.updateEditor": (input) => {
        patches.push(input)
        return null
      },
    })

    const field = await screen.findByTestId<HTMLInputElement>("settings-report-skill")
    expect(field.value).toBe("experiment-report")
    const save = screen.getByTestId<HTMLButtonElement>("settings-report-skill-save")
    expect(save.disabled).toBe(true)
    fireEvent.change(field, { target: { value: "  " } })
    expect(save.disabled).toBe(true)
    fireEvent.change(field, { target: { value: " lab-report " } })
    fireEvent.click(save)
    await waitFor(() => expect(patches).toEqual([{ reportSkill: "lab-report" }]))
  })

  test("Editor confirms file deletes by default and persists turning it back on", async () => {
    const patches: unknown[] = []
    renderSection(<EditorSection />, {
      "settings.get": () => ({ editor: { confirmFileDelete: false } }),
      "settings.updateEditor": (input) => {
        patches.push(input)
        return null
      },
    })

    const toggle = await screen.findByRole("switch", { name: "Confirm before deleting files" })
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"))
    fireEvent.click(toggle)
    await waitFor(() => expect(patches).toEqual([{ confirmFileDelete: true }]))
  })

  test("Editor keeps the safe default visible when font detection fails", async () => {
    renderSection(<EditorSection />, {
      "system.fonts": () => ({
        families: [],
        error: "System fonts could not be detected. The default monospace font is still available.",
      }),
    })

    expect((await screen.findByTestId("settings-editor-font-error")).textContent).toContain(
      "default monospace font",
    )
    expect(
      screen.getByRole<HTMLSelectElement>("combobox", { name: "Editor font family" }).value,
    ).toBe("default")
  })

  test("Appearance Advanced persists global Digital Rain density and speed", async () => {
    renderSection(<AppearanceSection />)

    const density = await screen.findByTestId<HTMLSelectElement>("settings-digital-rain-density")
    const speed = screen.getByTestId<HTMLSelectElement>("settings-digital-rain-speed")
    expect(density.value).toBe("normal")
    expect(speed.value).toBe("normal")

    fireEvent.change(density, { target: { value: "dense" } })
    fireEvent.change(speed, { target: { value: "slow" } })

    expect(window.localStorage.getItem("pi-lab.digitalRain.density")).toBe("dense")
    expect(window.localStorage.getItem("pi-lab.digitalRain.speed")).toBe("slow")
  })

  test("General does not offer a toggle to disable explicit quit confirmation", async () => {
    renderSection(<GeneralSection />, { "settings.get": () => ({ confirmOnQuit: false }) })
    await waitFor(() => expect(screen.getByTestId("settings-run-setup")).toBeTruthy())
    expect(screen.queryByTestId("settings-confirm-quit")).toBeNull()
  })

  test("General toggles background operation and OS login separately", async () => {
    const generalPatches: unknown[] = []
    const loginPatches: unknown[] = []
    renderSection(<GeneralSection />, {
      "settings.get": () => ({
        confirmOnQuit: true,
        worktreePerAgent: false,
        keepRunningAfterClose: true,
      }),
      "settings.updateGeneral": (input) => {
        generalPatches.push(input)
        return input
      },
      "system.startAtLogin": () => ({ enabled: false }),
      "system.setStartAtLogin": (input) => {
        loginPatches.push(input)
        return input
      },
    })
    const background = await screen.findByTestId("settings-keep-running-after-close")
    const login = await screen.findByTestId("settings-start-at-login")
    expect(background.getAttribute("aria-checked")).toBe("true")
    expect(login.getAttribute("aria-checked")).toBe("false")
    fireEvent.click(background)
    fireEvent.click(login)
    await waitFor(() => {
      expect(generalPatches).toContainEqual({ keepRunningAfterClose: false })
      expect(loginPatches).toContainEqual({ enabled: true })
    })
  })

  test("General shows the remembered quit choice and Ask every time resets it", async () => {
    const patches: unknown[] = []
    let quitChoice = "background"
    renderSection(<GeneralSection />, {
      "settings.get": () => ({ quitChoice }),
      "settings.updateGeneral": (input) => {
        patches.push(input)
        quitChoice = (input as { quitChoice: string }).quitChoice
        return { quitChoice }
      },
    })
    const choice = await screen.findByTestId("settings-quit-choice")
    await waitFor(() => expect(choice.textContent).toContain("Move to background"))
    fireEvent.click(screen.getByTestId("settings-quit-choice-reset"))
    await waitFor(() => expect(patches).toEqual([{ quitChoice: "ask" }]))
    await waitFor(() => expect(choice.textContent).toContain("Ask every time"))
    expect(screen.queryByTestId("settings-quit-choice-reset")).toBeNull()
  })

  test("General shows only Move to background or Ask every time, never a remembered Quit", async () => {
    // "quit" is a value saved before Quit stopped being rememberable.
    renderSection(<GeneralSection />, { "settings.get": () => ({ quitChoice: "quit" }) })
    const choice = await screen.findByTestId("settings-quit-choice")
    await waitFor(() => expect(choice.textContent).toBe("Ask every time"))
    expect(document.body.textContent).not.toContain("Remembered: Quit")
    expect(screen.queryByTestId("settings-quit-choice-reset")).toBeNull()
  })

  test("General does not offer a switch to hide the always-visible menu-bar icon", async () => {
    renderSection(<GeneralSection />, {})
    await waitFor(() => expect(screen.getByTestId("settings-run-setup")).toBeTruthy())
    expect(screen.queryByTestId("settings-menu-bar-icon")).toBeNull()
  })

  test("General lets the user select the public update channel", async () => {
    const patches: unknown[] = []
    renderSection(<GeneralSection />, {
      "settings.get": () => ({ publicUpdateChannel: "stable" }),
      "settings.updateGeneral": (input) => {
        patches.push(input)
        return { publicUpdateChannel: "beta" }
      },
    })
    const channel = await screen.findByTestId<HTMLSelectElement>("settings-update-channel")
    expect(channel.value).toBe("stable")
    expect(Array.from(channel.options, (option) => option.textContent)).toEqual(["Stable", "Beta"])
    fireEvent.change(channel, { target: { value: "beta" } })
    await waitFor(() => expect(patches).toContainEqual({ publicUpdateChannel: "beta" }))
  })

  test("General restores project tabs by default and lets the user turn restoration off", async () => {
    renderSection(<GeneralSection />, {
      "settings.get": () => ({ confirmOnQuit: true, worktreePerAgent: false }),
    })

    const toggle = await screen.findByTestId("settings-restore-project-tabs")
    expect(toggle.getAttribute("aria-checked")).toBe("true")
    fireEvent.click(toggle)
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    expect(window.localStorage.getItem("pi-lab.projectView.restoreTabs")).toBe("false")
  })

  test("agent chat search warns about sharing and enables project scope only after opt-in", async () => {
    let editor = { agentChatSearchEnabled: false, agentChatSearchScope: "project" }
    const update = vi.fn((input: unknown) => {
      editor = { ...editor, ...(input as Partial<typeof editor>) }
      return editor
    })
    renderSection(<AgentsSection />, {
      "server.hello": () => ({ capabilities: ["agent-chat-search"] }),
      "agents.list": () => [],
      "settings.get": () => ({ editor }),
      "settings.updateEditor": update,
      "settings.chatSavingFailed": () => false,
    })
    const toggle = await screen.findByTestId<HTMLButtonElement>("settings-agent-chat-search")
    const scope = screen.getByTestId<HTMLSelectElement>("settings-agent-chat-search-scope")
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    expect(scope.disabled).toBe(true)
    expect(scope.value).toBe("project")
    expect(screen.getByText(/provider.*secrets/i)).toBeTruthy()
    expect(screen.getByText(/new agents.*immediately/i)).toBeTruthy()
    fireEvent.click(toggle)
    await waitFor(() => expect(scope.disabled).toBe(false))
    fireEvent.change(scope, { target: { value: "all" } })
    await waitFor(() => expect(scope.value).toBe("all"))
    await waitFor(() => expect(toggle.disabled).toBe(false))
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"))
    expect(scope.disabled).toBe(true)
    expect(update.mock.calls.map(([patch]) => patch)).toEqual([
      { agentChatSearchEnabled: true },
      { agentChatSearchScope: "all" },
      { agentChatSearchEnabled: false },
    ])
  })

  test("older servers hide both agent chat search controls", async () => {
    renderSection(<AgentsSection />, {
      "server.hello": () => ({ capabilities: ["past-sessions", "chat-search"] }),
      "agents.list": () => [],
      "settings.get": () => ({ editor: { agentChatSearchEnabled: true } }),
    })
    await waitFor(() =>
      expect(screen.getByTestId<HTMLButtonElement>("settings-save-agent-chats").disabled).toBe(
        false,
      ),
    )
    expect(screen.queryByTestId("settings-agent-chat-search")).toBeNull()
    expect(screen.queryByTestId("settings-agent-chat-search-scope")).toBeNull()
  })

  test("Agents shows when saving agent chats failed and lets the user turn saving off", async () => {
    let editor = { saveAgentChats: true }
    renderSection(<AgentsSection />, {
      "agents.list": () => [],
      "settings.get": () => ({ editor }),
      "settings.chatSavingFailed": () => true,
      "settings.updateEditor": (input) => {
        editor = { ...editor, ...(input as typeof editor) }
        return editor
      },
    })
    expect(
      await screen.findByText("Chats are saved on this machine only, not synced anywhere"),
    ).toBeTruthy()
    expect(await screen.findByText(/PI Lab stopped saving chats/)).toBeTruthy()
    const toggle = screen.getByTestId("settings-save-agent-chats")
    expect(toggle.getAttribute("aria-checked")).toBe("true")
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"))
  })

  test("Agents section persists config storage and executable overrides", async () => {
    const updates: unknown[] = []
    renderSection(<AgentsSection />, {
      "agents.list": () => [
        {
          id: "claude-code",
          label: "Claude Code",
          available: true,
          executable: "/usr/local/bin/claude",
        },
        { id: "codex", label: "Codex", available: false, executable: "codex" },
      ],
      "settings.get": () => ({
        worktreePerAgent: false,
        agents: { projectConfigStorage: "app", executableOverrides: {} },
      }),
      "settings.updateAgents": (input) => {
        updates.push(input)
        return input
      },
    })

    fireEvent.change(await screen.findByTestId("settings-project-config-storage"), {
      target: { value: "both" },
    })
    const input = await screen.findByTestId("settings-agent-executable-claude-code")
    fireEvent.change(input, { target: { value: "/opt/bin/claude" } })
    fireEvent.blur(input)

    await waitFor(() => {
      expect(updates).toContainEqual({ projectConfigStorage: "both" })
      expect(updates).toContainEqual({
        executableOverrides: { "claude-code": "/opt/bin/claude" },
      })
    })
    expect(screen.getByText("Not found: codex")).toBeTruthy()
  })

  test("Agents rows offer Sign in when the CLI needs one, and Install with help when it is missing", async () => {
    const runs: unknown[] = []
    renderSection(<AgentsSection />, {
      "agents.list": () => [
        { id: "claude-code", label: "Claude Code", available: true, executable: "/bin/claude" },
        { id: "codex", label: "Codex", available: true, executable: "/bin/codex" },
        { id: "gemini", label: "Gemini", available: false, executable: "agy" },
      ],
      "setup.harnesses": () => ({
        harnesses: [
          {
            id: "claude-code",
            label: "Claude Code",
            executable: "/bin/claude",
            state: "unauthenticated",
          },
          { id: "codex", label: "Codex", executable: "/bin/codex", state: "authenticated" },
          { id: "gemini", label: "Gemini", executable: "agy", state: "missing" },
        ],
        apiConfigured: {},
      }),
      "settings.get": () => ({
        worktreePerAgent: false,
        agents: { projectConfigStorage: "app", executableOverrides: {} },
      }),
      "setup.startAgentRun": (input) => {
        runs.push(input)
        return { sessionId: `run-${runs.length}`, command: "run" }
      },
    })
    const signIn = await screen.findByTestId("settings-agent-sign-in-claude-code")
    expect(screen.getByText("Sign in needed")).toBeTruthy()
    expect(screen.queryByTestId("settings-agent-sign-in-codex")).toBeNull()
    const help = screen.getByTestId("settings-agent-install-gemini")
    expect(help.textContent).toContain("agy is the command-line agent of Google Antigravity.")
    expect(help.textContent).toContain(
      "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    )
    fireEvent.click(signIn)
    await screen.findByTestId("agent-run-dialog")
    expect(runs).toEqual([{ agentId: "claude-code", kind: "sign-in" }])
  })

  test("Agents settings saves model and effort per provider and can restore CLI defaults", async () => {
    const defaults: Record<string, { model?: string; effort?: string }> = {
      codex: { model: "initial", effort: "medium" },
      "claude-code": { model: "opus", effort: "high" },
    }
    const update = vi.fn((input: unknown) => {
      for (const [id, value] of Object.entries(
        (input as { launchDefaults: typeof defaults }).launchDefaults,
      )) {
        defaults[id] = { ...defaults[id], ...value }
      }
      return input
    })
    renderSection(<AgentsSection />, {
      "agents.list": () => [{ id: "codex", label: "Codex", available: true, executable: "codex" }],
      "settings.get": () => ({
        agents: { launchDefaults: defaults, executableOverrides: {}, projectConfigStorage: "app" },
      }),
      "settings.updateAgents": update,
    })
    const model = await screen.findByTestId("settings-agent-model-codex")
    await waitFor(() => expect((model as HTMLInputElement).value).toBe("initial"))
    fireEvent.change(model, { target: { value: "custom-model" } })
    fireEvent.blur(model)
    await waitFor(() => expect(defaults.codex?.model).toBe("custom-model"))
    fireEvent.change(screen.getByTestId("settings-agent-effort-codex"), {
      target: { value: "high" },
    })
    await waitFor(() => expect(defaults.codex?.effort).toBe("high"))
    expect(defaults["claude-code"]).toEqual({ model: "opus", effort: "high" })
    fireEvent.change(model, { target: { value: "" } })
    fireEvent.blur(model)
    await waitFor(() => expect(defaults.codex?.model).toBe(""))
    fireEvent.change(screen.getByTestId("settings-agent-effort-codex"), { target: { value: "" } })
    await waitFor(() => expect(defaults.codex?.effort).toBe(""))
  })

  test("Agents section surfaces config persistence failures", async () => {
    renderSection(<AgentsSection />, {
      "agents.list": () => [],
      "settings.get": () => ({
        worktreePerAgent: false,
        agents: {
          projectConfigStorage: "app",
          executableOverrides: {},
          setupCompleted: false,
        },
      }),
      "settings.updateAgents": () => {
        throw new Error("Could not save agent settings")
      },
    })

    fireEvent.change(await screen.findByTestId("settings-project-config-storage"), {
      target: { value: "project" },
    })
    expect((await screen.findByTestId("settings-agents-error")).textContent).toContain(
      "Could not save agent settings",
    )
  })

  test("Agents section turns Keychain protection on and shows a failure", async () => {
    let mode = "file"
    const sets: unknown[] = []
    renderSection(<AgentsSection />, {
      "agents.list": () => [],
      "settings.get": () => ({
        agents: { projectConfigStorage: "app", executableOverrides: {}, launchDefaults: {} },
      }),
      "server.secretProtection": () => mode,
      "server.setSecretProtection": (input) => {
        sets.push(input)
        if (sets.length > 1) throw new Error("Keychain is locked")
        mode = (input as { mode: string }).mode
        return mode
      },
    })
    const toggle = await screen.findByRole("switch", { name: "Protect saved keys with Keychain" })
    await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false))
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"))
    expect(sets).toEqual([{ mode: "keychain" }])
    await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(toggle)
    expect((await screen.findByTestId("settings-secret-protection-error")).textContent).toContain(
      "Keychain is locked",
    )
  })

  test("Notifications section lists recent notifications and an empty state", async () => {
    renderSection(<NotificationsSection />, {
      "settings.get": () => ({}),
      "server.notificationHistory": () => [
        {
          id: "n1",
          at: Date.now(),
          kind: "information",
          request: { eventType: "agent", title: "Agent done", body: "Run finished", target: null },
          sound: "chime",
        },
      ],
    })
    expect(await screen.findByText("Agent done")).toBeTruthy()
    expect(screen.getByText("Run finished")).toBeTruthy()
    cleanup()
    renderSection(<NotificationsSection />, {
      "settings.get": () => ({}),
      "server.notificationHistory": () => [],
    })
    expect(await screen.findByText("No notifications yet")).toBeTruthy()
  })

  test("Notifications section shows the persisted defaults with accessible controls", async () => {
    renderSection(<NotificationsSection />, {
      "settings.get": () => ({
        notifications: {
          muted: false,
          agentInput: { enabled: true, sound: "chime" },
          agentTurnCompletion: { enabled: true, sound: "success" },
          terminalCompletion: { enabled: true, sound: "success" },
          workflowStart: { enabled: false, sound: "pulse" },
          workflowCompletion: { enabled: true, sound: "success" },
          workflowFailure: { enabled: true, sound: "alert" },
        },
      }),
    })

    expect(
      (await screen.findByRole("switch", { name: "Mute all notifications" })).getAttribute(
        "aria-checked",
      ),
    ).toBe("false")
    expect(
      screen
        .getByRole("switch", { name: "Agent needs input notifications" })
        .getAttribute("aria-checked"),
    ).toBe("true")
    expect(
      screen
        .getByRole("switch", { name: "Agent finished its turn notifications" })
        .getAttribute("aria-checked"),
    ).toBe("true")
    expect(
      screen
        .getByRole("switch", { name: "Terminal command finished notifications" })
        .getAttribute("aria-checked"),
    ).toBe("true")
    expect(
      screen
        .getByRole("switch", { name: "Routine started notifications" })
        .getAttribute("aria-checked"),
    ).toBe("false")
    expect(
      (screen.getByRole("combobox", { name: "Routine failed sound" }) as HTMLSelectElement).value,
    ).toBe("alert")
    expect(screen.getByRole("button", { name: "Preview Routine failed sound" })).toBeTruthy()
  })

  test("Notifications section sends only changed event fields and mute state", async () => {
    const updates: unknown[] = []
    const notifications = {
      muted: false,
      agentInput: { enabled: true, sound: "chime" },
      agentTurnCompletion: { enabled: true, sound: "success" },
      terminalCompletion: { enabled: true, sound: "success" },
      workflowStart: { enabled: false, sound: "pulse" },
      workflowCompletion: { enabled: true, sound: "success" },
      workflowFailure: { enabled: true, sound: "alert" },
    }
    renderSection(<NotificationsSection />, {
      "settings.get": () => ({ notifications }),
      "settings.updateNotifications": (input) => {
        updates.push(input)
        return input
      },
    })

    fireEvent.click(await screen.findByRole("switch", { name: "Routine started notifications" }))
    await waitFor(() =>
      expect(updates).toContainEqual({
        workflowStart: { enabled: true },
      }),
    )

    fireEvent.click(screen.getByRole("switch", { name: "Agent finished its turn notifications" }))
    await waitFor(() =>
      expect(updates).toContainEqual({
        agentTurnCompletion: { enabled: false },
      }),
    )

    fireEvent.change(screen.getByRole("combobox", { name: "Agent needs input sound" }), {
      target: { value: "silent" },
    })
    await waitFor(() =>
      expect(updates).toContainEqual({
        agentInput: { sound: "silent" },
      }),
    )
    fireEvent.click(screen.getByRole("switch", { name: "Mute all notifications" }))
    await waitFor(() => expect(updates).toContainEqual({ muted: true }))
  })

  test("Silent sound preview reports its explicit no-audio outcome", async () => {
    renderSection(<NotificationsSection />, {
      "settings.get": () => ({
        notifications: {
          muted: false,
          agentInput: { enabled: true, sound: "silent" },
          agentTurnCompletion: { enabled: true, sound: "success" },
          terminalCompletion: { enabled: true, sound: "success" },
          workflowStart: { enabled: false, sound: "pulse" },
          workflowCompletion: { enabled: true, sound: "success" },
          workflowFailure: { enabled: true, sound: "alert" },
        },
      }),
    })

    await waitFor(() =>
      expect(
        (screen.getByRole("combobox", { name: "Agent needs input sound" }) as HTMLSelectElement)
          .value,
      ).toBe("silent"),
    )
    fireEvent.click(screen.getByRole("button", { name: "Preview Agent needs input sound" }))
    await waitFor(() =>
      expect(screen.getByTestId("notification-preview-status").textContent).toBe(
        "Agent needs input is set to Silent.",
      ),
    )
  })

  test("Caffeine section restores mode and scope and reports the live blocker state", async () => {
    renderSection(<CaffeineSection />, {
      "caffeine.status": () => ({
        mode: "auto",
        scope: "system-plus-display",
        held: true,
      }),
    })

    const mode = await screen.findByTestId<HTMLSelectElement>("settings-caffeine-mode")
    await waitFor(() => expect(mode.value).toBe("auto"))
    expect(screen.getByText("Prevent the computer from sleeping.")).toBeTruthy()
    expect(screen.getByTestId<HTMLSelectElement>("settings-caffeine-scope").value).toBe(
      "system-plus-display",
    )
    expect(screen.getByTestId("settings-caffeine-status").textContent).toContain("active")
    expect(screen.getByTestId("settings-caffeine-status").getAttribute("data-held")).toBe("true")
  })

  test("Caffeine Settings controls apply mode and scope through the controller", async () => {
    const modeUpdates: unknown[] = []
    const scopeUpdates: unknown[] = []
    let status: {
      mode: "off" | "auto"
      scope: "system-only" | "system-plus-display"
      held: boolean
    } = {
      mode: "off",
      scope: "system-only",
      held: false,
    }
    renderSection(<CaffeineSection />, {
      "caffeine.status": () => status,
      "caffeine.setMode": (input) => {
        modeUpdates.push(input)
        status = { ...status, mode: "auto" }
        return status
      },
      "caffeine.setScope": (input) => {
        scopeUpdates.push(input)
        status = { ...status, scope: "system-plus-display" }
        return status
      },
    })

    fireEvent.change(await screen.findByTestId("settings-caffeine-mode"), {
      target: { value: "auto" },
    })
    await waitFor(() => expect(modeUpdates).toContainEqual({ mode: "auto" }))

    fireEvent.change(screen.getByTestId("settings-caffeine-scope"), {
      target: { value: "system-plus-display" },
    })
    await waitFor(() => expect(scopeUpdates).toContainEqual({ scope: "system-plus-display" }))
  })

  test('Project view toggle persists "show code changes"', () => {
    renderSection(<ProjectViewSection />)
    fireEvent.click(screen.getByTestId("settings-show-code-changes"))
    expect(window.localStorage.getItem("pi-lab.projectView.showCodeChanges")).toBe("true")
  })

  test("Project view toggle sets the global default for the left Files column", () => {
    renderSection(<ProjectViewSection />)
    const toggle = screen.getByTestId("settings-show-files-panel")
    fireEvent.click(toggle)
    expect(window.localStorage.getItem("pi-lab.projectView.filesPanelDefault")).toBe("true")
  })

  test('Project view toggle persists "show skills"', () => {
    renderSection(<ProjectViewSection />)
    fireEvent.click(screen.getByTestId("settings-show-skills"))
    expect(window.localStorage.getItem("pi-lab.projectView.showSkillsPanel")).toBe("true")
  })

  test("Project view selects the main Markdown file for the chosen project", async () => {
    const selected: unknown[] = []
    renderSection(<ProjectViewSection />, {
      "projects.list": () => [
        { id: "p1", name: "Alpha", mainRelPath: null },
        { id: "p2", name: "Beta", mainRelPath: "RESEARCH.md" },
      ],
      "projects.setDocumentPath": (input) => {
        selected.push(input)
      },
    })

    await screen.findByRole("option", { name: "Beta" })
    fireEvent.change(screen.getByTestId("settings-main-project"), { target: { value: "p2" } })
    expect(screen.getByText("Main readme: RESEARCH.md")).toBeTruthy()
    fireEvent.change(screen.getByRole("textbox", { name: "Main Markdown path" }), {
      target: { value: "notes/Overview.md" },
    })
    fireEvent.click(screen.getByRole("button", { name: "Select" }))

    await waitFor(() =>
      expect(selected).toEqual([{ id: "p2", kind: "main", relPath: "notes/Overview.md" }]),
    )
  })

  test("Project view leaves type editing in right-click Edit project", async () => {
    renderSection(<ProjectViewSection />, {
      "projects.list": () => [{ id: "p1", name: "Alpha", typeId: "research", mainRelPath: null }],
    })
    await screen.findByRole("option", { name: "Alpha" })
    expect(screen.queryByTestId("settings-project-type")).toBeNull()
  })

  test("Sections shows four rows; Cluster/Analysis toggle, Experiments/Research Heartbeat not-yet-available", () => {
    renderSection(<SectionsSection />)

    // All four rows are present, defaulting to shown.
    const cluster = screen.getByTestId("settings-show-cluster-section")
    const analysis = screen.getByTestId("settings-show-analysis-section")
    const experiments = screen.getByTestId("settings-show-experiments-section")
    const heartbeat = screen.getByTestId("settings-show-research-heartbeat-section")
    expect(cluster.getAttribute("aria-checked")).toBe("true")
    expect(analysis.getAttribute("aria-checked")).toBe("true")

    // The unbuilt sections are shown as not-yet-available (disabled toggles).
    expect((experiments as HTMLButtonElement).disabled).toBe(true)
    expect((heartbeat as HTMLButtonElement).disabled).toBe(true)
    expect((cluster as HTMLButtonElement).disabled).toBe(false)

    // The live toggles persist their choice.
    fireEvent.click(cluster)
    expect(window.localStorage.getItem("pi-lab.sections.showCluster")).toBe("false")
    fireEvent.click(analysis)
    expect(window.localStorage.getItem("pi-lab.sections.showAnalysis")).toBe("false")
  })

  test("Sections has an Editor toggle, off by default, that shows the Editor row", () => {
    renderSection(<SectionsSection />)
    const editor = screen.getByTestId("settings-show-editor-section")
    expect(editor.getAttribute("aria-checked")).toBe("false")
    expect((editor as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(editor)
    expect(window.localStorage.getItem("pi-lab.sections.showEditor")).toBe("true")
    expect(editor.getAttribute("aria-checked")).toBe("true")
  })

  test("Editor section round-trips an autosave patch through settings.updateEditor", async () => {
    const patches: unknown[] = []
    renderSection(<EditorSection />, {
      "settings.get": () => ({
        editor: {
          autosave: false,
          vim: false,
          diagnosticsEnabled: false,
          typeChecker: "ty",
          formatOnSave: false,
          editorTheme: "default",
        },
      }),
      "settings.updateEditor": (input) => {
        patches.push(input)
        return {
          editor: {
            autosave: true,
            vim: false,
            diagnosticsEnabled: false,
            typeChecker: "ty",
            formatOnSave: false,
            editorTheme: "default",
          },
        }
      },
    })

    await waitFor(() => expect(screen.getByTestId("settings-editor-autosave")).toBeTruthy())
    fireEvent.click(screen.getByTestId("settings-editor-autosave"))
    await waitFor(() => expect(patches).toContainEqual({ autosave: true }))
  })

  test("Editor section round-trips the persisted diagnostics toggle", async () => {
    const patches: unknown[] = []
    renderSection(<EditorSection />, {
      "settings.get": () => ({
        editor: {
          autosave: false,
          vim: false,
          diagnosticsEnabled: false,
          typeChecker: "ty",
          formatOnSave: false,
          editorTheme: "default",
        },
      }),
      "settings.updateEditor": (input) => {
        patches.push(input)
        if (
          "customEditorThemes" in (input as object) &&
          (input as { customEditorThemes?: unknown[] }).customEditorThemes?.length === 0
        ) {
          throw new Error("Could not persist editor themes")
        }
        return input
      },
    })

    const toggle = await screen.findByTestId("settings-editor-diagnostics")
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    fireEvent.click(toggle)
    await waitFor(() => expect(patches).toContainEqual({ diagnosticsEnabled: true }))
  })

  test("Editor section round-trips an editor-theme patch through settings.updateEditor", async () => {
    const patches: unknown[] = []
    renderSection(<EditorSection />, {
      "settings.get": () => ({
        editor: {
          autosave: false,
          vim: false,
          diagnosticsEnabled: false,
          typeChecker: "ty",
          formatOnSave: false,
          editorTheme: "default",
        },
      }),
      "settings.updateEditor": (input) => {
        patches.push(input)
        return {
          editor: {
            autosave: false,
            vim: false,
            diagnosticsEnabled: false,
            typeChecker: "ty",
            formatOnSave: false,
            editorTheme: "tokyo-night",
          },
        }
      },
    })

    await waitFor(() => expect(screen.getByTestId("settings-editor-theme")).toBeTruthy())
    fireEvent.change(screen.getByTestId("settings-editor-theme"), {
      target: { value: "tokyo-night" },
    })
    await waitFor(() => expect(patches).toContainEqual({ editorTheme: "tokyo-night" }))
  })

  test("Editor theme picker groups Light themes before Dark, each label suffixed", async () => {
    renderSection(<EditorSection />, {
      "settings.get": () => ({
        editor: {
          autosave: false,
          vim: false,
          diagnosticsEnabled: false,
          typeChecker: "ty",
          formatOnSave: false,
          editorTheme: "default",
        },
      }),
    })

    const select = await screen.findByTestId<HTMLSelectElement>("settings-editor-theme")
    const groups = Array.from(select.querySelectorAll("optgroup"))
    expect(groups.map((group) => group.label)).toEqual(["Light", "Dark"])

    const lightOptions = Array.from(groups[0]?.querySelectorAll("option") ?? [])
    const darkOptions = Array.from(groups[1]?.querySelectorAll("option") ?? [])
    expect(lightOptions.length + darkOptions.length).toBeGreaterThanOrEqual(12)
    expect(lightOptions.length).toBeGreaterThanOrEqual(4)
    expect(darkOptions.length).toBeGreaterThanOrEqual(4)
    for (const option of lightOptions) expect(option.textContent?.endsWith("(Light)")).toBe(true)
    for (const option of darkOptions) expect(option.textContent?.endsWith("(Dark)")).toBe(true)

    // The stored "default" shows GitHub for the current (light) appearance.
    expect(select.value).toBe("github-light")
  })

  test("Editor theme picker shows GitHub (Dark) for the stored default in dark appearance", async () => {
    window.localStorage.setItem("pi-lab.theme", "dark")
    renderSection(<EditorSection />, {
      "settings.get": () => ({
        editor: {
          autosave: false,
          vim: false,
          diagnosticsEnabled: false,
          typeChecker: "ty",
          formatOnSave: false,
          editorTheme: "default",
        },
      }),
    })
    const select = await screen.findByTestId<HTMLSelectElement>("settings-editor-theme")
    expect(select.value).toBe("github-dark")
  })

  test("Editor custom-theme gallery selects/removes persisted themes and shows import errors", async () => {
    const patches: unknown[] = []
    const custom = {
      id: "custom:ocean:abc",
      name: "Ocean",
      mode: "dark" as const,
      colors: { background: "#102030", foreground: "#ddeeff" },
      tokenColors: [],
    }
    renderSection(<EditorSection />, {
      "settings.get": () => ({
        editor: {
          autosave: false,
          vim: false,
          diagnosticsEnabled: false,
          typeChecker: "ty",
          formatOnSave: false,
          editorTheme: custom.id,
          customEditorThemes: [custom],
          pythonRunDestination: "central",
        },
      }),
      "settings.updateEditor": (input) => {
        patches.push(input)
        if (typeof input === "object" && input !== null && "customEditorThemes" in input) {
          throw new Error("Could not persist editor themes")
        }
        return input
      },
      "system.importEditorThemes": () => ({
        themes: [],
        errors: [{ filename: "bad.json", message: "Theme file is not valid JSON" }],
      }),
    })

    expect(await screen.findByTestId("settings-custom-editor-theme")).toBeTruthy()
    fireEvent.click(screen.getByTestId(`settings-remove-editor-theme-${custom.id}`))
    await waitFor(() =>
      expect(patches).toContainEqual({
        customEditorThemes: [],
        editorTheme: "default",
      }),
    )
    await waitFor(() =>
      expect(screen.getByTestId("settings-editor-theme-errors").textContent).toContain(
        "Could not persist editor themes",
      ),
    )

    fireEvent.click(screen.getByTestId("settings-import-editor-themes"))
    await waitFor(() =>
      expect(screen.getByTestId("settings-editor-theme-errors").textContent).toContain("bad.json"),
    )
  })
})

import { TriggersSection } from "./TriggersSection"

test("changes one permission and links several Zotero collections to a project", async () => {
  const allow = vi.fn(() => ({ ok: true })),
    save = vi.fn(() => ({ ok: true }))
  renderSection(<TriggersSection />, {
    "projects.list": () => [{ id: "p", name: "Paper" }],
    "automations.triggerSettings": () => ({ permissions: {}, collections: {} }),
    "automations.setPermission": allow,
    "automations.setCollections": save,
  })
  fireEvent.click(await screen.findByTestId("permission-zotero"))
  await waitFor(() => expect(allow).toHaveBeenCalledWith({ source: "zotero", allowed: true }))
  fireEvent.change(await screen.findByTestId("project-collections"), {
    target: { value: "ABCD0001, ABCD0002" },
  })
  fireEvent.click(screen.getByTestId("save-collections"))
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({ projectId: "p", collections: ["ABCD0001", "ABCD0002"] }),
  )
})
