import { QueryClient } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { AppProviders } from "../providers/AppProviders"
import { createFakeTrpcClient } from "../test/fakeTrpcClient"
import { FirstRunSetup } from "./FirstRunSetup"

const ENVIRONMENT = {
  harnesses: [
    { id: "claude-code", label: "Claude Code", executable: "claude", state: "authenticated" },
    { id: "codex", label: "Codex", executable: "codex", state: "missing" },
  ],
  github: { executable: "gh", state: "authenticated", account: "octo", connectivity: "available" },
  zotero: "installed",
  apiConfigured: { "claude-code": false, codex: false },
} as const

/** Each setup row has its own check: harness rows, GitHub and Zotero. */
const ROW_HANDLERS = {
  "setup.harnesses": () => ({
    harnesses: ENVIRONMENT.harnesses,
    apiConfigured: ENVIRONMENT.apiConfigured,
  }),
  "setup.github": () => ENVIRONMENT.github,
  "setup.zotero": () => ENVIRONMENT.zotero,
}

function renderSetup(
  handlers: Record<string, (input: unknown) => unknown | Promise<unknown>>,
  onClose = vi.fn(),
) {
  const client = createFakeTrpcClient({
    "settings.updateAgents": (input) => input,
    // The wizard sizes the window to its content while it is shown.
    "system.fitWindowToContent": () => undefined,
    "system.restoreWindowSize": () => undefined,
    "providers.keys": () => ({}),
    "system.startAtLogin": () => ({ available: false, enabled: false }),
    ...ROW_HANDLERS,
    "settings.get": () => ({
      agents: { projectConfigStorage: "app", executableOverrides: {}, setupCompleted: false },
    }),
    ...handlers,
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <AppProviders client={client} queryClient={queryClient}>
      <FirstRunSetup onClose={onClose} />
    </AppProviders>,
  )
  return { onClose }
}

beforeEach(() => window.localStorage.clear())

describe("FirstRunSetup", () => {
  test("chat import waits for a request and skipping setup never copies the preview", async () => {
    const preview = vi.fn(() => ({
      token: "setup",
      sources: [{ app: "Claude Code", count: 1, bytes: 1500, headlessCount: 0, headlessBytes: 0 }],
      unreadable: 0,
    }))
    const copy = vi.fn()
    const { onClose } = renderSetup({
      "server.hello": () => ({ capabilities: ["chat-import", "chat-import-agent"] }),
      "chat.previewImport": preview,
      "chat.importChats": copy,
      "setup.skip": () => undefined,
    })
    const scan = await screen.findByTestId("setup-import-claude-code")
    expect(scan.textContent).toBe("Import threads")
    expect(screen.queryByTestId("setup-import-codex")).toBeNull()
    expect(preview).not.toHaveBeenCalled()
    fireEvent.click(scan)
    expect((await screen.findByTestId("chat-import-source")).textContent).toContain("1.5 KB")
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    fireEvent.click(within(screen.getByRole("banner")).getByRole("button", { name: "Skip setup" }))
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(preview).toHaveBeenCalledWith("claude-code")
    expect(preview).toHaveBeenCalledOnce()
    expect(copy).not.toHaveBeenCalled()
  })

  test("leaves the public update channel in Settings when finishing setup", async () => {
    const previous = window.piLab
    window.piLab = {
      ...previous,
      appIcon: { ...previous?.appIcon, getChannel: async () => "beta" },
    } as NonNullable<typeof window.piLab>
    const update = vi.fn((input: unknown) => input)
    try {
      const { onClose } = renderSetup({
        "settings.get": () => ({
          publicUpdateChannel: "stable",
          agents: { setupCompleted: false },
        }),
        "settings.updateGeneral": update,
        "setup.complete": () => ({ ok: true }),
      })
      await screen.findByText("Detected")
      expect(screen.queryByLabelText("Update channel")).toBeNull()
      fireEvent.click(screen.getByRole("button", { name: "Finish setup" }))
      await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
      expect(update).not.toHaveBeenCalled()
    } finally {
      window.piLab = previous
    }
  })

  test("changes interface language during setup and persists the choice", async () => {
    renderSetup({})
    const language = await screen.findByLabelText<HTMLSelectElement>("Language")
    expect(Array.from(language.options).map((option) => option.value)).toEqual([
      "en",
      "es",
      "nb",
      "zh-CN",
      "ko",
      "ja",
      "ar",
    ])
    fireEvent.change(language, { target: { value: "es" } })
    expect(await screen.findByRole("heading", { name: "Configurar PI Lab" })).toBeTruthy()
    expect(window.localStorage.getItem("pi-lab.interface.language")).toBe("es")
  })

  test("shows compact detected subscriptions and automatically chooses the only detected agent", async () => {
    renderSetup({})

    expect(await screen.findByText("Detected")).toBeTruthy()
    expect(screen.getByText("Not detected")).toBeTruthy()
    expect(await screen.findByText("Default agent")).toBeTruthy()
    expect(screen.getByText("GitHub")).toBeTruthy()
    expect(screen.getByText("Zotero")).toBeTruthy()
    expect(screen.queryByText(/Chat mode/u)).toBeNull()
    expect(screen.queryByText(/Executable path/u)).toBeNull()
    expect(screen.queryByText(/Log in/u)).toBeNull()
  })

  test("a closed Zotero with its library on this computer is detected", async () => {
    renderSetup({ "setup.zotero": () => "ready" })
    expect(await screen.findAllByText("Detected")).toHaveLength(2)
    expect(screen.queryByText("Installed")).toBeNull()
  })

  test("shows Checking… instead of Not detected until the environment check finishes", async () => {
    let resolveHarnesses: (value: unknown) => void = () => undefined
    let resolveGithub: (value: unknown) => void = () => undefined
    let resolveZotero: (value: unknown) => void = () => undefined
    renderSetup({
      "setup.harnesses": () => new Promise((resolve) => (resolveHarnesses = resolve)),
      "setup.github": () => new Promise((resolve) => (resolveGithub = resolve)),
      "setup.zotero": () => new Promise((resolve) => (resolveZotero = resolve)),
    })

    // Six agent cards + GitHub + Zotero.
    expect((await screen.findAllByText("Checking…")).length).toBe(8)
    expect(screen.queryByText("Not detected")).toBeNull()
    expect(screen.queryByText("Detected")).toBeNull()
    expect(screen.queryByText("Not found")).toBeNull()

    resolveHarnesses(ROW_HANDLERS["setup.harnesses"]())
    resolveGithub(ENVIRONMENT.github)
    resolveZotero(ENVIRONMENT.zotero)
    expect(await screen.findByText("Detected")).toBeTruthy()
    expect(screen.getByText("Not detected")).toBeTruthy()
    expect(screen.getByText("octo")).toBeTruthy()
    expect(screen.queryByText("Checking…")).toBeNull()
  })

  test("each row shows its own result while a slower check still says Checking…", async () => {
    let resolveGithub: (value: unknown) => void = () => undefined
    renderSetup({ "setup.github": () => new Promise((resolve) => (resolveGithub = resolve)) })

    expect(await screen.findByText("Detected")).toBeTruthy()
    expect(screen.getByText("Not detected")).toBeTruthy()
    expect(screen.getByText("Installed")).toBeTruthy()
    expect(screen.getAllByText("Checking…")).toHaveLength(1)
    expect(screen.queryByText("octo")).toBeNull()

    resolveGithub(ENVIRONMENT.github)
    expect(await screen.findByText("octo")).toBeTruthy()
    expect(screen.queryByText("Checking…")).toBeNull()
  })

  test("shows Checking… again while Recheck runs", async () => {
    let checking = false
    const releases: (() => void)[] = []
    /** Answer at once on the first check; on a recheck, wait until released. */
    const held = (value: () => unknown) => (): unknown =>
      checking ? new Promise((resolve) => releases.push(() => resolve(value()))) : value()
    renderSetup({
      "setup.harnesses": held(ROW_HANDLERS["setup.harnesses"]),
      "setup.github": held(ROW_HANDLERS["setup.github"]),
      "setup.zotero": held(ROW_HANDLERS["setup.zotero"]),
    })
    expect(await screen.findByText("Detected")).toBeTruthy()
    checking = true
    fireEvent.click(screen.getByRole("button", { name: "Recheck" }))
    // The two fixture agent cards + GitHub + Zotero.
    expect((await screen.findAllByText("Checking…")).length).toBe(4)
    for (const release of releases) release()
    await waitFor(() => expect(screen.queryByText("Checking…")).toBeNull())
    expect(screen.getByText("Not detected")).toBeTruthy()
  })

  test("renders local integrations in one row and makes a failed Codex check retryable", async () => {
    const harnesses = vi.fn(() => ({
      apiConfigured: ENVIRONMENT.apiConfigured,
      harnesses: ENVIRONMENT.harnesses.map((harness) =>
        harness.id === "codex"
          ? {
              ...harness,
              state: "error" as const,
              message: "Codex returned an unknown status",
            }
          : harness,
      ),
    }))
    renderSetup({ "setup.harnesses": harnesses })

    expect(await screen.findByText("Codex returned an unknown status")).toBeTruthy()
    expect(screen.getByTitle("Clone, push, and create pull requests.")).toBeTruthy()
    expect(screen.getByTitle("Use your local library as a research source.")).toBeTruthy()
    fireEvent.click(screen.getByTestId("setup-error-show-codex"))
    expect(screen.getByText("codex login status")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Retry detection" }))
    await waitFor(() => expect(harnesses).toHaveBeenCalledTimes(2))
  })

  test("a failed auth update after saving a key shows one error", async () => {
    renderSetup({
      "setup.saveApiKey": () => ({ configured: true }),
      "settings.updateAgents": () => {
        throw new Error("Could not update sign-in")
      },
    })
    fireEvent.click(await screen.findByTestId("setup-auth-claude-code-api-key"))
    fireEvent.change(screen.getByLabelText("Claude Code API key"), {
      target: { value: "synthetic" },
    })
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    expect(await screen.findAllByText("Could not update sign-in")).toHaveLength(1)
  })

  test("reveals an API field only after explicit choice and never retains its value in the renderer", async () => {
    const saved: unknown[] = []
    const agentPatches: unknown[] = []
    renderSetup({
      "setup.saveApiKey": (input) => {
        saved.push(input)
        return { configured: true }
      },
      "settings.updateAgents": (input) => {
        agentPatches.push(input)
        return {}
      },
    })

    fireEvent.click(await screen.findByTestId("setup-auth-claude-code-api-key"))
    const input = screen.getByLabelText("Claude Code API key")
    expect(input.getAttribute("type")).toBe("password")
    fireEvent.change(input, { target: { value: "sk-local-secret" } })
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    await waitFor(() =>
      expect(saved).toEqual([{ agentId: "claude-code", apiKey: "sk-local-secret" }]),
    )
    await waitFor(() => expect(screen.queryByLabelText("Claude Code API key")).toBeNull())
    // Saving the key makes Claude Code launch with it.
    await waitFor(() =>
      expect(agentPatches).toEqual([
        { launchDefaults: { "claude-code": { authMethod: "api-key" } } },
      ]),
    )
  })

  test("Add another agent says more agents are coming soon", async () => {
    renderSetup({})
    fireEvent.click(await screen.findByTestId("setup-add-agent"))
    expect(screen.getByText(/Coming soon/)).toBeTruthy()
  })

  test("lets several detected subscriptions stay without a default", async () => {
    renderSetup({
      "setup.harnesses": () => ({
        apiConfigured: ENVIRONMENT.apiConfigured,
        harnesses: ENVIRONMENT.harnesses.map((harness) => ({ ...harness, state: "authenticated" })),
      }),
    })

    expect(await screen.findAllByText("Click to set as default")).toHaveLength(2)
    expect(screen.queryByText("Default agent")).toBeNull()
    fireEvent.click(screen.getAllByText("Detected")[1] as HTMLElement)
    fireEvent.click(await screen.findByText("Default agent"))
    await waitFor(() => expect(screen.queryByText("Default agent")).toBeNull())
  })

  test("Theme shows the look in use when the saved choice is System, and a click saves Light or Dark", async () => {
    window.localStorage.setItem("pi-lab.theme", "system")
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    try {
      renderSetup({})
      const theme = within(await screen.findByRole("group", { name: "Theme" }))
      const light = theme.getByRole<HTMLInputElement>("radio", { name: "Light" })
      const dark = theme.getByRole<HTMLInputElement>("radio", { name: "Dark" })
      expect(theme.getAllByRole("radio")).toHaveLength(2)
      expect(dark.checked).toBe(true)
      expect(window.localStorage.getItem("pi-lab.theme")).toBe("system")
      fireEvent.click(light)
      expect(light.checked).toBe(true)
      expect(window.localStorage.getItem("pi-lab.theme")).toBe("light")
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test("offers Start at login on by default and turns it on when setup finishes", async () => {
    const loginPatches: unknown[] = []
    renderSetup({
      "system.startAtLogin": () => ({ enabled: false }),
      "system.setStartAtLogin": (input) => {
        loginPatches.push(input)
        return input
      },
      "setup.complete": () => ({ ok: true }),
    })
    const toggle = await screen.findByTestId("setup-start-at-login")
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"))
    expect(loginPatches).toEqual([])
    fireEvent.click(screen.getByTestId("first-run-setup-finish"))
    await waitFor(() => expect(loginPatches).toContainEqual({ enabled: true }))
  })

  test("a user who turns Start at login off finishes without enabling it", async () => {
    const loginPatches: unknown[] = []
    renderSetup({
      "system.startAtLogin": () => ({ enabled: false }),
      "system.setStartAtLogin": (input) => {
        loginPatches.push(input)
        return input
      },
      "setup.complete": () => ({ ok: true }),
    })
    const toggle = await screen.findByTestId("setup-start-at-login")
    fireEvent.click(toggle)
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    fireEvent.click(screen.getByTestId("first-run-setup-finish"))
    await waitFor(() => expect(screen.getByTestId("first-run-setup-finish")).toBeTruthy())
    expect(loginPatches).not.toContainEqual({ enabled: true })
  })

  test("has three cards: quick choices, agents with the session mode, and local integrations", async () => {
    renderSetup({ "system.startAtLogin": () => ({ enabled: false }) })
    const language = await screen.findByLabelText<HTMLSelectElement>("Language")
    const cards = screen.getByTestId("first-run-setup-scroll").querySelectorAll("section")
    expect(cards).toHaveLength(3)
    const [choices, agents, integrations] = cards
    expect(choices?.contains(screen.getByRole("group", { name: "Theme" }))).toBe(true)
    expect(choices?.contains(screen.getByRole("switch", { name: "Completion sound" }))).toBe(true)
    expect(choices?.contains(language)).toBe(true)
    expect(choices?.contains(screen.getByRole("switch", { name: "Start at login" }))).toBe(true)
    expect(agents?.contains(screen.getByRole("group", { name: "Default session mode" }))).toBe(true)
    expect(agents?.contains(screen.getByTestId("setup-add-agent"))).toBe(true)
    expect(integrations?.textContent).toContain("GitHub")
    expect(integrations?.textContent).toContain("Zotero")
    expect(screen.queryByText(/Local-only/)).toBeNull()
    expect(
      Array.from(language.options)
        .map((option) => option.text)
        .slice(0, 3),
    ).toEqual(["English", "Español", "Norsk"])
  })

  test("saves the default session mode only on Finish", async () => {
    const complete = vi.fn(() => ({ completed: true }))
    const { onClose } = renderSetup({
      "settings.get": () => ({
        agents: { setupCompleted: false },
        editor: { structuredChat: false, saveAgentChats: true },
      }),
      "setup.complete": complete,
    })
    const mode = within(await screen.findByRole("group", { name: "Default session mode" }))
    const chat = mode.getByRole<HTMLInputElement>("radio", { name: "Chat" })
    await waitFor(() => expect(chat.disabled).toBe(false))
    expect(mode.getByRole<HTMLInputElement>("radio", { name: "Terminal" }).checked).toBe(true)
    fireEvent.click(chat)
    expect(chat.checked).toBe(true)
    expect(complete).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Finish setup" }))
    await waitFor(() =>
      expect(complete).toHaveBeenCalledWith({ sound: "silent", structuredChat: true }),
    )
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  })

  test("sound is off at first and finishes with a sound when turned on", async () => {
    const completed: unknown[] = []
    const setup = renderSetup({
      "setup.complete": (input) => {
        completed.push(input)
        return { completed: true }
      },
    })
    const sound = await screen.findByRole("switch", { name: "Completion sound" })
    expect(sound.getAttribute("aria-checked")).toBe("false")
    fireEvent.click(sound)
    expect(sound.getAttribute("aria-checked")).toBe("true")
    fireEvent.click(screen.getByRole("button", { name: "Finish setup" }))
    await waitFor(() => expect(completed).toEqual([{ sound: "success" }]))
    await waitFor(() => expect(setup.onClose).toHaveBeenCalledOnce())
  })

  test("running setup again keeps the sounds chosen in Settings unless the switch changes", async () => {
    const completed: unknown[] = []
    renderSetup({
      "settings.get": () => ({
        agents: { setupCompleted: true },
        notifications: {
          agentTurnCompletion: { sound: "silent" },
          terminalCompletion: { sound: "pulse" },
          workflowCompletion: { sound: "alert" },
        },
      }),
      "setup.complete": (input) => {
        completed.push(input)
        return { completed: true }
      },
    })
    const sound = await screen.findByRole("switch", { name: "Completion sound" })
    await waitFor(() => expect(sound.getAttribute("aria-checked")).toBe("true"))
    fireEvent.click(screen.getByRole("button", { name: "Finish setup" }))
    await waitFor(() => expect(completed).toEqual([{}]))
    fireEvent.click(sound)
    fireEvent.click(screen.getByRole("button", { name: "Finish setup" }))
    await waitFor(() => expect(completed).toEqual([{}, { sound: "silent" }]))
  })
})

describe("OpenCode in the setup wizard", () => {
  const withOpencode = (state: "missing" | "unauthenticated") => ({
    "setup.harnesses": () => ({
      harnesses: [
        ...ENVIRONMENT.harnesses,
        { id: "opencode", label: "OpenCode", executable: "opencode", state },
      ],
      apiConfigured: { ...ENVIRONMENT.apiConfigured, opencode: false },
    }),
  })

  test("shows how to install OpenCode when it is missing", async () => {
    renderSetup(withOpencode("missing"))
    const install = await screen.findByTestId("setup-install-show-opencode")
    expect(screen.queryByTestId("setup-install-opencode")).toBeNull()
    fireEvent.click(install)
    const help = await screen.findByTestId("setup-install-opencode")
    expect(help.textContent).toContain("npm install -g @opencode/cli")
    expect(help.textContent).toContain("brew install anomalyco/tap/opencode-v2")
  })

  test("Provider: pick a provider, save its key, then pick a model from the provider's list", async () => {
    let launchDefaults: Record<string, Record<string, unknown>> = {}
    const updateAgents = vi.fn((input: unknown) => {
      const patch = input as { launchDefaults?: Record<string, Record<string, unknown>> }
      for (const [id, values] of Object.entries(patch.launchDefaults ?? {})) {
        launchDefaults = { ...launchDefaults, [id]: { ...launchDefaults[id], ...values } }
      }
      return input
    })
    const saveKey = vi.fn((_input: unknown) => ({ configured: true }))
    let keySaved = false
    renderSetup({
      ...withOpencode("unauthenticated"),
      "settings.get": () => ({ agents: { setupCompleted: false, launchDefaults } }),
      "settings.updateAgents": updateAgents,
      "providers.keys": () => ({ openrouter: keySaved }),
      "providers.saveKey": (input) => {
        keySaved = true
        return saveKey(input)
      },
      "providers.models": () => ["alpha/coder", "recursive/flint-v1.1:free"],
    })
    fireEvent.click(await screen.findByTestId("setup-auth-opencode-api-key"))
    await waitFor(() =>
      expect(updateAgents).toHaveBeenCalledWith({
        // A model saved for another choice would not fit this one: it is cleared.
        launchDefaults: { opencode: { authMethod: "api-key", model: "" } },
      }),
    )
    fireEvent.change(await screen.findByLabelText("OpenCode provider"), {
      target: { value: "openrouter" },
    })
    await waitFor(() =>
      expect(updateAgents).toHaveBeenCalledWith({
        launchDefaults: { opencode: { provider: "openrouter", model: "" } },
      }),
    )
    fireEvent.change(await screen.findByLabelText("OpenRouter API key"), {
      target: { value: "test-key" },
    })
    fireEvent.click(screen.getByTestId("provider-key-save-opencode"))
    await waitFor(() =>
      expect(saveKey).toHaveBeenCalledWith({
        providerId: "openrouter",
        providerUrl: "",
        apiKey: "test-key",
      }),
    )
    const model = await screen.findByLabelText<HTMLInputElement>("OpenCode model")
    await waitFor(() => {
      const list = document.getElementById(model.getAttribute("list") ?? "")
      expect(
        Array.from(list?.querySelectorAll("option") ?? []).map((option) => option.value),
      ).toEqual(["alpha/coder", "recursive/flint-v1.1:free"])
    })
    fireEvent.change(model, { target: { value: "recursive/flint-v1.1:free" } })
    fireEvent.blur(model)
    await waitFor(() =>
      expect(updateAgents).toHaveBeenCalledWith({
        launchDefaults: { opencode: { model: "recursive/flint-v1.1:free" } },
      }),
    )
  })
})

describe("Other provider for Claude Code and Codex in the setup wizard", () => {
  test("a 4th sign-in choice with the presets each agent can use; a saved key can be removed; a Custom key belongs to its address", async () => {
    let launchDefaults: Record<string, Record<string, unknown>> = {}
    const updateAgents = vi.fn((input: unknown) => {
      const patch = input as { launchDefaults?: Record<string, Record<string, unknown>> }
      for (const [id, values] of Object.entries(patch.launchDefaults ?? {})) {
        launchDefaults = { ...launchDefaults, [id]: { ...launchDefaults[id], ...values } }
      }
      return input
    })
    let keys: Record<string, boolean> = { openrouter: true, "custom:https://a.example": true }
    const removeKey = vi.fn((input: unknown) => {
      keys = { ...keys, openrouter: false }
      return input
    })
    renderSetup({
      "settings.get": () => ({ agents: { setupCompleted: false, launchDefaults } }),
      "settings.updateAgents": updateAgents,
      "providers.keys": () => keys,
      "providers.removeKey": removeKey,
      "providers.models": () => ["recursive/flint-v1.1:free"],
    })
    fireEvent.click(await screen.findByTestId("setup-auth-claude-code-other-provider"))
    await waitFor(() =>
      expect(updateAgents).toHaveBeenCalledWith({
        launchDefaults: { "claude-code": { authMethod: "other-provider", model: "" } },
      }),
    )
    const claudeProvider = await screen.findByLabelText<HTMLSelectElement>("Claude Code provider")
    expect(Array.from(claudeProvider.options).map((option) => option.value)).toEqual([
      "",
      "openrouter",
      "deepseek",
      "zai",
      "kimi",
      "ollama",
      "custom",
    ])
    fireEvent.click(await screen.findByTestId("setup-auth-codex-other-provider"))
    const codexProvider = await screen.findByLabelText<HTMLSelectElement>("Codex provider")
    // Z.ai's address has no Responses API, which Codex needs.
    expect(Array.from(codexProvider.options).map((option) => option.value)).not.toContain("zai")

    fireEvent.change(claudeProvider, { target: { value: "openrouter" } })
    fireEvent.click(await screen.findByTestId("provider-key-remove-claude-code"))
    await waitFor(() =>
      expect(removeKey).toHaveBeenCalledWith({ providerId: "openrouter", providerUrl: "" }),
    )
    expect(await screen.findByLabelText("OpenRouter API key")).toBeTruthy()

    fireEvent.change(claudeProvider, { target: { value: "custom" } })
    const address = await screen.findByLabelText("Claude Code provider address")
    fireEvent.change(address, { target: { value: "https://a.example" } })
    fireEvent.blur(address)
    expect(await screen.findByTestId("provider-key-remove-claude-code")).toBeTruthy()
    // Another address does not have the first address's key.
    fireEvent.change(address, { target: { value: "https://b.example" } })
    fireEvent.blur(address)
    expect(await screen.findByLabelText("Custom API key")).toBeTruthy()
    expect(screen.queryByTestId("provider-key-remove-claude-code")).toBeNull()
  })

  test("a Custom key is saved for the address in the field, even when Save is clicked right after editing it", async () => {
    const saveKey = vi.fn((input: unknown) => input)
    renderSetup({
      "settings.get": () => ({
        agents: {
          setupCompleted: false,
          launchDefaults: {
            "claude-code": {
              authMethod: "other-provider",
              provider: "custom",
              providerUrl: "https://a.example",
            },
          },
        },
      }),
      "providers.keys": () => ({}),
      "providers.saveKey": saveKey,
      "providers.models": () => [],
    })
    fireEvent.change(await screen.findByLabelText("Custom API key"), {
      target: { value: "key-for-b" },
    })
    fireEvent.change(screen.getByLabelText("Claude Code provider address"), {
      target: { value: "https://b.example" },
    })
    fireEvent.click(screen.getByTestId("provider-key-save-claude-code"))
    await waitFor(() =>
      expect(saveKey).toHaveBeenCalledWith({
        providerId: "custom",
        providerUrl: "https://b.example",
        apiKey: "key-for-b",
      }),
    )
  })
})

// Mocked: the terminal pane is a button that ends the run, so these tests check
// the wizard's buttons and the result after the run; the PTY itself is covered
// by the router tests and the end-to-end test (agent-signin.spec.ts).
vi.mock("../Terminal/Terminal", () => ({
  Terminal: (props: { sessionId: string; onExit?: (code: number | null) => void }) => (
    <button type="button" onClick={() => props.onExit?.(0)}>
      {`end run ${props.sessionId}`}
    </button>
  ),
}))

describe("Sign in and Install in the setup wizard", () => {
  const harnesses = (states: Record<string, string>) => ({
    "setup.harnesses": () => ({
      harnesses: [
        { id: "claude-code", label: "Claude Code", executable: "claude", state: states.claude },
        { id: "codex", label: "Codex", executable: "codex", state: states.codex },
      ],
      apiConfigured: { "claude-code": false, codex: false },
    }),
  })

  test("an agent that needs a sign-in shows Sign in, which runs its login and shows the result", async () => {
    const runs: unknown[] = []
    const checks: unknown[] = []
    renderSetup({
      ...harnesses({ claude: "unauthenticated", codex: "authenticated" }),
      "setup.startAgentRun": (input) => {
        runs.push(input)
        return { sessionId: "run-1", command: "/usr/local/bin/claude auth login" }
      },
      "setup.checkAgent": (input) => {
        checks.push(input)
        return {
          id: "claude-code",
          label: "Claude Code",
          executable: "claude",
          state: "authenticated",
        }
      },
      "terminal.kill": () => ({ ok: true }),
    })
    const card = await screen.findByTestId("setup-sign-in-claude-code")
    expect(screen.queryByText(/PI Lab never reads or stores it/)).toBeNull()
    expect(screen.getAllByText("Sign in needed").length).toBeGreaterThan(0)
    expect(screen.queryByTestId("setup-sign-in-codex")).toBeNull()
    fireEvent.click(card)
    const dialog = await screen.findByTestId("agent-run-dialog")
    expect(runs).toEqual([{ agentId: "claude-code", kind: "sign-in" }])
    await waitFor(() => expect(dialog.textContent).toContain("/usr/local/bin/claude auth login"))
    fireEvent.click(await screen.findByRole("button", { name: "end run run-1" }))
    await waitFor(() =>
      expect(screen.getByTestId("agent-run-result").textContent).toContain(
        "Signed in to Claude Code.",
      ),
    )
    expect(checks).toEqual([{ agentId: "claude-code", kind: "sign-in" }])
    fireEvent.click(screen.getByTestId("agent-run-done"))
    await waitFor(() => expect(screen.queryByTestId("agent-run-dialog")).toBeNull())
  })

  test("a missing agent explains what it is, shows the official command and offers Install, then Sign in", async () => {
    const runs: unknown[] = []
    renderSetup({
      ...harnesses({ claude: "authenticated", codex: "missing" }),
      "setup.startAgentRun": (input) => {
        runs.push(input)
        return { sessionId: `run-${runs.length}`, command: "install codex" }
      },
      "setup.checkAgent": () => ({
        id: "codex",
        label: "Codex",
        executable: "/home/u/.local/bin/codex",
        state: "unauthenticated",
      }),
      "terminal.kill": () => ({ ok: true }),
    })
    const install = await screen.findByTestId("setup-install-show-codex")
    expect(screen.queryByTestId("setup-install-codex")).toBeNull()
    fireEvent.click(install)
    const help = await screen.findByTestId("setup-install-codex")
    expect(help.textContent).toContain("Codex is OpenAI's coding agent for the terminal.")
    expect(help.textContent).toContain("curl -fsSL https://chatgpt.com/codex/install.sh | sh")
    fireEvent.click(screen.getByTestId("setup-install-run-codex"))
    await screen.findByTestId("agent-run-dialog")
    fireEvent.click(await screen.findByRole("button", { name: "end run run-1" }))
    const signIn = await screen.findByTestId("agent-run-sign-in")
    expect(screen.getByTestId("agent-run-result").textContent).toContain(
      "Codex is installed. Sign in next.",
    )
    fireEvent.click(signIn)
    await waitFor(() =>
      expect(runs).toEqual([
        { agentId: "codex", kind: "install" },
        { agentId: "codex", kind: "sign-in" },
      ]),
    )
  })

  test("a failed start shows its message in the window", async () => {
    renderSetup({
      ...harnesses({ claude: "unauthenticated", codex: "authenticated" }),
      "setup.startAgentRun": () => {
        throw new Error("Claude Code is not installed (PI Lab cannot find claude)")
      },
    })
    fireEvent.click(await screen.findByTestId("setup-sign-in-claude-code"))
    expect((await screen.findByRole("alert")).textContent).toContain("Claude Code is not installed")
  })
})

describe("Sign in and Install window: closing and checking again", () => {
  test("closing while the command starts ends that command once it has started", async () => {
    let release: (value: unknown) => void = () => {}
    const kills: unknown[] = []
    renderSetup({
      "setup.harnesses": () => ({
        harnesses: [
          {
            id: "claude-code",
            label: "Claude Code",
            executable: "claude",
            state: "unauthenticated",
          },
        ],
        apiConfigured: { "claude-code": false },
      }),
      "setup.startAgentRun": () =>
        new Promise((resolve) => {
          release = resolve
        }),
      "terminal.kill": (input) => {
        kills.push(input)
        return { ok: true }
      },
    })
    fireEvent.click(await screen.findByTestId("setup-sign-in-claude-code"))
    fireEvent.click(await screen.findByTestId("agent-run-close"))
    await waitFor(() => expect(screen.queryByTestId("agent-run-dialog")).toBeNull())
    release({ sessionId: "late-run", command: "claude auth login" })
    await waitFor(() => expect(kills).toEqual([{ sessionId: "late-run" }]))
  })

  test("after an install that PI Lab cannot find yet, Recheck checks again without installing again", async () => {
    const runs: unknown[] = []
    let checks = 0
    renderSetup({
      "setup.harnesses": () => ({
        harnesses: [{ id: "codex", label: "Codex", executable: "codex", state: "missing" }],
        apiConfigured: { codex: false },
      }),
      "setup.startAgentRun": (input) => {
        runs.push(input)
        return { sessionId: "run-1", command: "install codex" }
      },
      "setup.checkAgent": () => {
        checks += 1
        return {
          id: "codex",
          label: "Codex",
          executable: "codex",
          state: checks === 1 ? "missing" : "unauthenticated",
        }
      },
      "terminal.kill": () => ({ ok: true }),
    })
    fireEvent.click(await screen.findByTestId("setup-install-show-codex"))
    fireEvent.click(await screen.findByTestId("setup-install-run-codex"))
    fireEvent.click(await screen.findByRole("button", { name: "end run run-1" }))
    fireEvent.click(await screen.findByTestId("agent-run-recheck"))
    await screen.findByTestId("agent-run-sign-in")
    expect(runs).toEqual([{ agentId: "codex", kind: "install" }])
    expect(checks).toBe(2)
  })
})

test("setup offers automatic approvals on by default for the selected agent only", async () => {
  const update = vi.fn()
  renderSetup({ "settings.updateAgents": update })
  const toggle = await screen.findByTestId<HTMLInputElement>("auto-approvals-claude-code")
  expect(toggle.checked).toBe(true)
  expect(screen.queryByTestId("yolo-claude-code")).toBeNull()
  fireEvent.click(toggle)
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith({
      launchDefaults: { "claude-code": { permissionMode: "manual" } },
    }),
  )
})

test.each([
  ["pi", "Pi"],
  ["omp", "Oh My Pi"],
])("Setup offers %s login or shared provider controls", async (id, label) => {
  let launchDefaults = {}
  renderSetup({
    "setup.harnesses": () => ({
      harnesses: [{ id, label, executable: id, state: "unauthenticated" }],
      apiConfigured: {},
    }),
    "settings.get": () => ({ agents: { setupCompleted: false, launchDefaults } }),
    "settings.updateAgents": (input) => {
      launchDefaults = (input as { launchDefaults: object }).launchDefaults
      return input
    },
  })
  await screen.findByTestId(`setup-sign-in-${id}`)
  expect(screen.getByTestId(`setup-auth-${id}-subscription`).getAttribute("aria-pressed")).toBe(
    "true",
  )
  expect(screen.queryByTestId(`setup-auth-${id}-api-key`)).toBeNull()
  expect(screen.queryByTestId(`setup-auth-${id}-shell-key`)).toBeNull()
  fireEvent.click(screen.getByTestId(`setup-auth-${id}-other-provider`))
  const provider = await screen.findByLabelText<HTMLSelectElement>(`${label} provider`)
  expect(Array.from(provider.options, (option) => option.value)).toContain("openrouter")
  expect(screen.queryByTestId(`setup-sign-in-${id}`)).toBeNull()
  expect(screen.queryByText("Sign in needed")).toBeNull()
})

test("Shell settings is not offered, but a saved choice shows until another one is picked", async () => {
  let launchDefaults: Record<string, object> = { "claude-code": { authMethod: "shell-key" } }
  renderSetup({
    "settings.get": () => ({ agents: { setupCompleted: false, launchDefaults } }),
    "settings.updateAgents": (input) => {
      launchDefaults = (input as { launchDefaults: Record<string, object> }).launchDefaults
      return input
    },
  })
  const saved = await screen.findByTestId("setup-auth-claude-code-shell-key")
  expect(saved.getAttribute("aria-pressed")).toBe("true")
  expect(screen.queryByTestId("setup-auth-codex-shell-key")).toBeNull()
  fireEvent.click(screen.getByTestId("setup-auth-claude-code-subscription"))
  await waitFor(() => expect(screen.queryByTestId("setup-auth-claude-code-shell-key")).toBeNull())
})

test("a key in the login shell shows as a button on the card, and its window points to API key", async () => {
  let warnings = [{ agentId: "claude-code", variables: ["ANTHROPIC_API_KEY"] }]
  const update = vi.fn((input: unknown) => {
    warnings = []
    return input
  })
  renderSetup({ "setup.shellKeyWarnings": () => warnings, "settings.updateAgents": update })
  const open = await screen.findByTestId("setup-shell-key-warning-claude-code-show")
  expect(screen.queryByTestId("setup-shell-key-warning-claude-code")).toBeNull()
  fireEvent.click(open)
  const warning = await screen.findByTestId("setup-shell-key-warning-claude-code")
  expect(warning.textContent).toContain("ANTHROPIC_API_KEY")
  expect(warning.textContent).toContain("set this agent's sign-in to API key")
  expect(screen.queryByRole("button", { name: "Use my shell's settings" })).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Don't show again" }))
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith({
      launchDefaults: { "claude-code": { shellKeyWarningDismissed: true } },
    }),
  )
  await waitFor(() =>
    expect(screen.queryByTestId("setup-shell-key-warning-claude-code-show")).toBeNull(),
  )
})
