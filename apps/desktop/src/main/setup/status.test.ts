import type { TerminalAgent } from "@pi-lab/shared"
import { describe, expect, test, vi } from "vitest"
import type { SetupProbe } from "./probe"
import { detectGitHub, detectHarnesses } from "./status"

const CATALOG: TerminalAgent[] = [
  { id: "claude-code", label: "Claude Code", command: "claude", detect: "claude" },
  { id: "codex", label: "Codex", command: "codex", detect: "codex" },
  { id: "future-agent", label: "Future", command: "future", detect: "future" },
]

test("honors overrides, probes only Claude/Codex, and returns allowlisted fields", async () => {
  const probe = vi.fn<SetupProbe>(async ({ command }) =>
    command.includes("claude")
      ? {
          code: 0,
          stdout: JSON.stringify({
            loggedIn: true,
            authMethod: "oauth",
            email: "researcher@example.test",
            subscriptionType: "Max",
            accessToken: "must-not-leak",
          }),
          stderr: "sk-secret-must-not-leak",
          timedOut: false,
        }
      : {
          code: 0,
          stdout: "Logged in using ChatGPT",
          stderr: "",
          timedOut: false,
        },
  )
  const resolveExecutable = vi.fn(async (candidate: string) => `/resolved/${candidate}`)

  const statuses = await detectHarnesses(
    CATALOG,
    { "claude-code": "/custom/claude" },
    { resolveExecutable, probe, environment: { PATH: "/resolved" } },
  )

  expect(resolveExecutable.mock.calls.map(([candidate]) => candidate)).toEqual([
    "/custom/claude",
    "codex",
  ])
  expect(probe).toHaveBeenCalledTimes(2)
  expect(statuses).toEqual([
    {
      id: "claude-code",
      label: "Claude Code",
      executable: "/resolved//custom/claude",
      state: "authenticated",
      method: "OAuth",
      account: "researcher@example.test",
      plan: "Max",
    },
    {
      id: "codex",
      label: "Codex",
      executable: "/resolved/codex",
      state: "authenticated",
      method: "ChatGPT",
    },
  ])
  expect(JSON.stringify(statuses)).not.toContain("accessToken")
  expect(JSON.stringify(statuses)).not.toContain("sk-secret")
})

describe("explicit setup states", () => {
  test("invalid override stays missing without a PATH fallback or probe", async () => {
    const probe = vi.fn<SetupProbe>()
    const resolveExecutable = vi.fn(async () => null)

    await expect(
      detectHarnesses(
        CATALOG.slice(0, 1),
        { "claude-code": "/missing/claude" },
        {
          resolveExecutable,
          probe,
          environment: {},
        },
      ),
    ).resolves.toEqual([
      {
        id: "claude-code",
        label: "Claude Code",
        executable: "/missing/claude",
        state: "missing",
      },
    ])
    expect(resolveExecutable).toHaveBeenCalledWith("/missing/claude")
    expect(probe).not.toHaveBeenCalled()
  })

  test("maps logged-out and timed-out harness checks without raw output", async () => {
    const probe = vi
      .fn<SetupProbe>()
      .mockResolvedValueOnce({
        code: 1,
        stdout: JSON.stringify({ loggedIn: false, authMethod: "none", secret: "hidden" }),
        stderr: "",
        timedOut: false,
      })
      .mockResolvedValueOnce({
        code: null,
        stdout: "",
        stderr: "private filesystem detail",
        timedOut: true,
      })

    const statuses = await detectHarnesses(
      CATALOG,
      {},
      {
        resolveExecutable: async (value) => value,
        probe,
        environment: {},
      },
    )

    expect(statuses).toEqual([
      {
        id: "claude-code",
        label: "Claude Code",
        executable: "claude",
        state: "unauthenticated",
        method: "None",
      },
      {
        id: "codex",
        label: "Codex",
        executable: "codex",
        state: "error",
        message: "Status check timed out",
      },
    ])
    expect(JSON.stringify(statuses)).not.toContain("private filesystem")
    expect(JSON.stringify(statuses)).not.toContain("hidden")
  })

  test("recognizes the current Codex login result when it is written to stderr", async () => {
    const statuses = await detectHarnesses(
      CATALOG.slice(1, 2),
      {},
      {
        resolveExecutable: async (value) => value,
        probe: async () => ({
          code: 0,
          stdout: "",
          stderr: "Logged in using ChatGPT",
          timedOut: false,
        }),
        environment: {},
      },
    )

    expect(statuses).toEqual([
      {
        id: "codex",
        label: "Codex",
        executable: "codex",
        state: "authenticated",
        method: "ChatGPT",
      },
    ])
  })

  test("reports a logged-out Codex CLI as needing sign-in", async () => {
    const [status] = await detectHarnesses(
      CATALOG.slice(1, 2),
      {},
      {
        resolveExecutable: async (value) => value,
        probe: async () => ({ code: 1, stdout: "Not logged in", stderr: "", timedOut: false }),
        environment: {},
      },
    )
    expect(status?.state).toBe("unauthenticated")
  })

  test("drops secret-looking values even when they occupy account, method, or plan fields", async () => {
    const [status] = await detectHarnesses(
      CATALOG.slice(0, 1),
      {},
      {
        resolveExecutable: async (value) => value,
        probe: async () => ({
          code: 0,
          stdout: JSON.stringify({
            loggedIn: true,
            authMethod: "sk-secret-method",
            email: "sk-secret-account",
            subscriptionType: "sk-secret-plan",
          }),
          stderr: "",
          timedOut: false,
        }),
        environment: {},
      },
    )

    expect(status).toEqual({
      id: "claude-code",
      label: "Claude Code",
      executable: "claude",
      state: "authenticated",
    })
    expect(JSON.stringify(status)).not.toContain("sk-secret")
  })
})

describe("Gemini (agy) status", () => {
  const GEMINI: TerminalAgent[] = [{ id: "gemini", label: "Gemini", command: "agy", detect: "agy" }]

  async function geminiStatus(output: Awaited<ReturnType<SetupProbe>>) {
    const probe = vi.fn<SetupProbe>(async () => output)
    const [status] = await detectHarnesses(
      GEMINI,
      {},
      { resolveExecutable: async (value) => `/bin/${value}`, probe, environment: {} },
    )
    return { status, probe }
  }

  test("signed in when `agy models` lists models", async () => {
    const { status, probe } = await geminiStatus({
      code: 0,
      stdout: "Fetching available models...\ngemini-3.8-flash-high\tGemini 3.8 Flash (High)\n",
      stderr: "",
      timedOut: false,
    })
    expect(probe).toHaveBeenCalledWith({ command: "/bin/agy", args: ["models"], env: {} })
    expect(status).toEqual({
      id: "gemini",
      label: "Gemini",
      executable: "/bin/agy",
      state: "authenticated",
    })
  })

  test("not signed in when `agy models` asks to sign in", async () => {
    const { status } = await geminiStatus({
      code: 1,
      stdout: "Fetching available models...\n",
      stderr: "Error: Please sign in to view available models.",
      timedOut: false,
    })
    expect(status?.state).toBe("unauthenticated")
  })

  test("error on timeout", async () => {
    const { status } = await geminiStatus({ code: null, stdout: "", stderr: "", timedOut: true })
    expect(status).toMatchObject({ state: "error", message: "Status check timed out" })
  })

  test("missing when agy is not found", async () => {
    const probe = vi.fn<SetupProbe>()
    const [status] = await detectHarnesses(
      GEMINI,
      {},
      { resolveExecutable: async () => null, probe, environment: {} },
    )
    expect(status).toEqual({ id: "gemini", label: "Gemini", executable: "agy", state: "missing" })
    expect(probe).not.toHaveBeenCalled()
  })
})

describe("GitHub status", () => {
  test("parses only the active successful account", async () => {
    const result = await detectGitHub({
      resolveExecutable: async () => "/opt/bin/gh",
      probe: async () => ({
        code: 0,
        stdout: JSON.stringify({
          hosts: {
            "github.com": [
              { active: false, state: "success", login: "old" },
              {
                active: true,
                state: "success",
                login: "researcher",
                token: "must-not-leak",
              },
            ],
          },
        }),
        stderr: "",
        timedOut: false,
      }),
      environment: {},
    })

    expect(result).toEqual({
      executable: "/opt/bin/gh",
      state: "authenticated",
      account: "researcher",
      connectivity: "available",
    })
    expect(JSON.stringify(result)).not.toContain("token")
  })

  test("reports a missing optional gh without invoking it", async () => {
    const probe = vi.fn<SetupProbe>()
    await expect(
      detectGitHub({
        resolveExecutable: async () => null,
        probe,
        environment: {},
      }),
    ).resolves.toEqual({
      executable: "gh",
      state: "missing",
      connectivity: "unchecked",
    })
    expect(probe).not.toHaveBeenCalled()
  })
})

const STATUS_LIST_ARGS = ["auth", "list", "--standalone", "--format", "json"]

describe("OpenCode status", () => {
  const OPENCODE: TerminalAgent[] = [
    { id: "opencode", label: "OpenCode", command: "opencode", detect: "opencode" },
  ]

  async function opencodeStatus(output: Awaited<ReturnType<SetupProbe>>) {
    const probe = vi.fn<SetupProbe>(async () => output)
    const [status] = await detectHarnesses(
      OPENCODE,
      {},
      { resolveExecutable: async (value) => `/bin/${value}`, probe, environment: {} },
    )
    return { status, probe }
  }

  test("signed in when OpenCode lists a login (with a private server, never its shared background one)", async () => {
    const { status, probe } = await opencodeStatus({
      code: 0,
      stdout: JSON.stringify([
        {
          id: "openrouter",
          name: "OpenRouter",
          connections: [{ type: "env", name: "OPENROUTER_API_KEY" }],
        },
      ]),
      stderr: "",
      timedOut: false,
    })
    expect(probe).toHaveBeenCalledWith({
      command: "/bin/opencode",
      args: ["auth", "list", "--standalone", "--format", "json"],
      env: {},
    })
    expect(status).toEqual({
      id: "opencode",
      label: "OpenCode",
      executable: "/bin/opencode",
      state: "authenticated",
      account: "OpenRouter",
    })
  })

  test("not signed in when OpenCode has no login", async () => {
    const { status } = await opencodeStatus({
      code: 0,
      stdout: "[]\n",
      stderr: "",
      timedOut: false,
    })
    expect(status?.state).toBe("unauthenticated")
  })

  test("error on output it cannot read", async () => {
    const { status } = await opencodeStatus({
      code: 1,
      stdout: "",
      stderr: "boom",
      timedOut: false,
    })
    expect(status).toMatchObject({ state: "error", message: "OpenCode returned an unknown status" })
  })

  test("OpenCode 1 is reported as too old, with how to update", async () => {
    const probe = vi.fn<SetupProbe>(async ({ args }) =>
      args[0] === "--version"
        ? { code: 0, stdout: "1.14.2\n", stderr: "", timedOut: false }
        : { code: 0, stdout: "[]", stderr: "", timedOut: false },
    )
    const [status] = await detectHarnesses(
      OPENCODE,
      {},
      { resolveExecutable: async (value) => `/bin/${value}`, probe, environment: {} },
    )
    expect(status).toMatchObject({ state: "error" })
    expect(status?.message).toContain("OpenCode 2")
    expect(status?.message).toContain("1.14.2")
    expect(probe).not.toHaveBeenCalledWith(expect.objectContaining({ args: STATUS_LIST_ARGS }))
  })

  test("missing when opencode is not found", async () => {
    const probe = vi.fn<SetupProbe>()
    const [status] = await detectHarnesses(
      OPENCODE,
      {},
      { resolveExecutable: async () => null, probe, environment: {} },
    )
    expect(status).toEqual({
      id: "opencode",
      label: "OpenCode",
      executable: "opencode",
      state: "missing",
    })
    expect(probe).not.toHaveBeenCalled()
  })
})

test("Pi and Oh My Pi report login without returning CLI account or model details", async () => {
  const catalog = [
    { id: "pi", label: "Pi", command: "pi", detect: "pi" },
    { id: "omp", label: "Oh My Pi", command: "omp", detect: "omp" },
  ]
  const dependencies = {
    resolveExecutable: async (command: string) => command,
    environment: {},
    probe: vi.fn<SetupProbe>(),
  }
  const output = (stdout: string) => ({ stdout, code: 0, stderr: "", timedOut: false })
  dependencies.probe
    .mockResolvedValueOnce(output("No models available. Use /login"))
    .mockResolvedValueOnce(output('{"models":[{"selector":"apple/on-device"}]}'))
  expect(await detectHarnesses(catalog, {}, dependencies)).toMatchObject([
    { id: "pi", state: "unauthenticated" },
    { id: "omp", state: "unauthenticated" },
  ])
  expect(dependencies.probe.mock.calls.map(([probe]) => probe.args)).toEqual([
    ["--no-extensions", "--list-models"],
    ["models", "--no-extensions", "--json"],
  ])
  dependencies.probe
    .mockResolvedValueOnce(
      output("provider    model   context  max-out  thinking  images\nexample  private  128k"),
    )
    .mockResolvedValueOnce(output('{"models":[{"selector":"example/private"}]}'))
  const results = await detectHarnesses(catalog, {}, dependencies)
  expect(results).toMatchObject([
    { id: "pi", state: "authenticated" },
    { id: "omp", state: "authenticated" },
  ])
  expect(JSON.stringify(results)).not.toContain("private")
  dependencies.probe.mockResolvedValue(output("private error detail"))
  const errors = await detectHarnesses(catalog, {}, dependencies)
  expect(errors).toMatchObject([
    { id: "pi", state: "error" },
    { id: "omp", state: "error" },
  ])
  expect(JSON.stringify(errors)).not.toContain("private")
})
