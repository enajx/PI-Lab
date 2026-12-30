import fc from "fast-check"
import { describe, expect, test } from "vitest"
import { BUILTIN_AGENTS, getAgent, type TerminalAgent } from "./catalog"
import {
  buildLaunchArgv,
  buildNonInteractiveLaunchArgv,
  launchesWithConversationId,
  newConversationId,
  supportsOneShot,
} from "./command"

test("one-shot launches place saved defaults before the prompt and after Codex exec", () => {
  const codex = getAgent("codex")
  const claude = getAgent("claude-code")
  if (!codex || !claude) throw new Error("Missing built-in agent")
  const options = { model: "custom-model", effort: "high" }
  expect(buildNonInteractiveLaunchArgv(codex, "prompt", options)).toEqual([
    "codex",
    "exec",
    "--skip-git-repo-check",
    "--model",
    "custom-model",
    "--config",
    'model_reasoning_effort="high"',
    "prompt",
  ])
  expect(buildNonInteractiveLaunchArgv(claude, "prompt", options)).toEqual([
    "claude",
    "--model",
    "custom-model",
    "--effort",
    "high",
    "-p",
    "prompt",
  ])
})

test("one-shot Codex on Other provider gets the provider in -c flags after exec, and no key", () => {
  const codex = getAgent("codex")
  if (!codex) throw new Error("Missing built-in agent")
  const argv = buildNonInteractiveLaunchArgv(codex, "prompt", {
    authMethod: "other-provider",
    provider: "custom",
    providerUrl: "http://127.0.0.1:8080/v1/",
    model: "coder-1",
  })
  expect(argv).toEqual([
    "codex",
    "exec",
    "--skip-git-repo-check",
    "-c",
    'model_providers.pi-lab={ name = "Custom (PI Lab)", base_url = "http://127.0.0.1:8080/v1", env_key = "PI_LAB_PROVIDER_API_KEY" }',
    "-c",
    'model_provider="pi-lab"',
    "--model",
    "coder-1",
    "prompt",
  ])
  // Not for other sign-in choices, nor for a provider Codex cannot use.
  expect(buildNonInteractiveLaunchArgv(codex, "p", { provider: "openrouter" })).not.toContain("-c")
  expect(
    buildNonInteractiveLaunchArgv(codex, "p", { authMethod: "other-provider", provider: "zai" }),
  ).not.toContain("-c")
})

describe("buildLaunchArgv", () => {
  test("adds each extra folder with the agent's extra-folder flag, and -- so the prompt is never read as a folder", () => {
    for (const id of ["claude-code", "codex"]) {
      const agent = getAgent(id)
      if (!agent) throw new Error(`Missing built-in agent ${id}`)
      expect(buildLaunchArgv(agent, { extraDirs: ["/papers/my paper"], args: ["hello"] })).toEqual([
        agent.command,
        ...(agent.defaultArgs ?? []),
        "--add-dir",
        "/papers/my paper",
        "--",
        "hello",
      ])
      expect(buildLaunchArgv(agent, { extraDirs: ["/p"] })).toEqual([
        agent.command,
        ...(agent.defaultArgs ?? []),
        "--add-dir",
        "/p",
      ])
    }
  })
  test("an agent without an extra-folder flag gets no extra folder", () => {
    const agent: TerminalAgent = { id: "plain", label: "Plain", command: "plain", detect: "plain" }
    expect(buildLaunchArgv(agent, { extraDirs: ["/papers/p"], args: ["hello"] })).toEqual([
      "plain",
      "hello",
    ])
  })
  test("applies provider model and effort before the prompt without shell interpolation", () => {
    const codex = getAgent("codex")
    const claude = getAgent("claude-code")
    if (!codex || !claude) throw new Error("Missing built-in agent")
    expect(
      buildLaunchArgv(codex, { model: "custom model", effort: "high", args: ["hello"] }),
    ).toEqual([
      "codex",
      ...(codex.defaultArgs ?? []),
      "--model",
      "custom model",
      "--config",
      'model_reasoning_effort="high"',
      "hello",
    ])
    expect(buildLaunchArgv(claude, { model: "opus", effort: "medium" })).toEqual([
      "claude",
      ...(claude.defaultArgs ?? []),
      "--model",
      "opus",
      "--effort",
      "medium",
    ])
  })
  test("launches the agent's binary", () => {
    const agent = getAgent("claude-code")
    if (!agent) throw new Error("claude-code missing from catalog")
    expect(buildLaunchArgv(agent)).toEqual(["claude"])
  })
  test("appends default args then extra args, in order", () => {
    const agent: TerminalAgent = {
      id: "x",
      label: "X",
      command: "x",
      detect: "x",
      defaultArgs: ["--default"],
    }
    expect(buildLaunchArgv(agent, { args: ["--extra", "value"] })).toEqual([
      "x",
      "--default",
      "--extra",
      "value",
    ])
  })
  test("every built-in agent's argv starts with its command", () => {
    for (const agent of BUILTIN_AGENTS) {
      expect(buildLaunchArgv(agent)[0]).toBe(agent.command)
    }
  })

  // Property-based: invariants over all agents and arg lists.
  const agentArb = fc.record({
    id: fc.string(),
    label: fc.string(),
    command: fc.string({ minLength: 1 }),
    detect: fc.string(),
    defaultArgs: fc.array(fc.string()),
  })

  test("argv[0] is always the command", () => {
    fc.assert(
      fc.property(
        agentArb,
        fc.array(fc.string()),
        (agent, args) => buildLaunchArgv(agent, { args })[0] === agent.command,
      ),
    )
  })
  test("preserves default args then extra args, in order and length", () => {
    fc.assert(
      fc.property(agentArb, fc.array(fc.string()), (agent, args) => {
        const argv = buildLaunchArgv(agent, { args })
        const expected = [agent.command, ...agent.defaultArgs, ...args]
        return argv.length === expected.length && argv.every((value, i) => value === expected[i])
      }),
    )
  })
})

describe("buildNonInteractiveLaunchArgv", () => {
  test("uses Claude print mode and preserves the prompt as one exact argv value", () => {
    const prompt = "review this; $(touch /tmp/never) && echo nope"
    expect(
      buildNonInteractiveLaunchArgv(
        {
          id: "claude-code",
          label: "Claude Code",
          command: "/custom/claude",
          detect: "claude",
          defaultArgs: ["--model", "sonnet"],
        },
        prompt,
      ),
    ).toEqual(["/custom/claude", "--model", "sonnet", "-p", prompt])
  })

  test("uses Codex exec mode and preserves the prompt as one exact argv value", () => {
    const prompt = "fix `README.md` | tee leaked"
    expect(
      buildNonInteractiveLaunchArgv(
        {
          id: "codex",
          label: "Codex",
          command: "codex",
          detect: "codex",
        },
        prompt,
      ),
    ).toEqual(["codex", "exec", "--skip-git-repo-check", prompt])
  })

  test("rejects harnesses without a supported one-shot contract", () => {
    expect(() =>
      buildNonInteractiveLaunchArgv(
        {
          id: "future-agent",
          label: "Future Agent",
          command: "future-agent",
          detect: "future-agent",
        },
        "go",
      ),
    ).toThrow(/does not support non-interactive workflows/i)
  })
})

describe("Gemini (agy) launches", () => {
  const gemini = getAgent("gemini")

  test("interactive launch adds folders, model and effort, and passes the prompt with -i", () => {
    if (!gemini) throw new Error("Missing built-in agent gemini")
    expect(
      buildLaunchArgv(gemini, {
        model: "gemini-3.8-flash",
        effort: "high",
        extraDirs: ["/papers/p"],
        args: ["hello"],
      }),
    ).toEqual([
      "agy",
      "--model",
      "gemini-3.8-flash",
      "--effort",
      "high",
      "--settings",
      '{"trustedWorkspaces":["/papers/p"]}',
      "--add-dir",
      "/papers/p",
      "-i",
      "hello",
    ])
  })

  test("the working and extra folders are trusted for this session only", () => {
    if (!gemini) throw new Error("Missing built-in agent gemini")
    expect(
      buildLaunchArgv(gemini, {
        workingDir: "/repo",
        extraDirs: ["/papers/p"],
        authMethod: "api-key",
      }),
    ).toEqual([
      "agy",
      "--settings",
      '{"trustedWorkspaces":["/repo","/papers/p"],"modelProvider":"gemini"}',
      "--add-dir",
      "/papers/p",
    ])
  })

  test("API key login sets the Gemini API provider for this session only", () => {
    if (!gemini) throw new Error("Missing built-in agent gemini")
    expect(buildLaunchArgv(gemini, { authMethod: "api-key" })).toEqual([
      "agy",
      "--settings",
      '{"modelProvider":"gemini"}',
    ])
    expect(buildLaunchArgv(gemini, { authMethod: "subscription" })).toEqual(["agy"])
  })

  test("one-shot runs are not supported", () => {
    if (!gemini) throw new Error("Missing built-in agent gemini")
    expect(() => buildNonInteractiveLaunchArgv(gemini, "prompt")).toThrow(
      "does not support non-interactive",
    )
  })
})

describe("OpenCode launches", () => {
  const opencode = getAgent("opencode")
  if (!opencode) throw new Error("Missing built-in agent opencode")
  test("interactive launch runs a private OpenCode server and takes the prompt with --prompt", () => {
    expect(
      buildLaunchArgv(opencode, {
        model: "ignored-in-argv",
        extraDirs: ["/papers/p"],
        args: ["hello there"],
        conversation: { id: "ses_abc", resume: false },
      }),
    ).toEqual(["opencode", "--standalone", "--session", "ses_abc", "--prompt", "hello there"])
  })
  test("a resumed conversation uses the same --session flag", () => {
    expect(buildLaunchArgv(opencode, { conversation: { id: "ses_abc", resume: true } })).toEqual([
      "opencode",
      "--standalone",
      "--session",
      "ses_abc",
    ])
  })
  test("one-shot runs use opencode run with a private server", () => {
    expect(buildNonInteractiveLaunchArgv(opencode, "do it", { model: "x/y" })).toEqual([
      "opencode",
      "run",
      "--standalone",
      "do it",
    ])
  })
  test("OpenCode starts with a conversation id it accepts (ses_ prefix)", () => {
    expect(launchesWithConversationId("opencode")).toBe(true)
    expect(newConversationId("opencode")).toMatch(/^ses_[0-9a-f]{32}$/)
    expect(newConversationId("claude-code")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    )
  })
})

test.each(["pi", "omp"])("Pi launches %s with the same session UUID for start and resume", (id) => {
  const agent = getAgent(id)
  if (!agent) throw new Error(`Missing ${id}`)
  const session = newConversationId(id)
  expect(launchesWithConversationId(id)).toBe(true)
  expect(session).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  const model = "local/coder"
  const options = { model, effort: "high" }
  const expected = [id, "--model", model, "--thinking", "high"]
  const prompt = "--help me with this"
  expect(buildLaunchArgv(agent)).toEqual([id])
  for (const resume of [false, true]) {
    expect(
      buildLaunchArgv(agent, { ...options, conversation: { id: session, resume }, args: [prompt] }),
    ).toEqual([...expected, "--session-id", session, "--", prompt])
  }
  expect(supportsOneShot(agent)).toBe(true)
  expect(buildNonInteractiveLaunchArgv(agent, prompt, options)).toEqual([
    ...expected,
    "--print",
    "--",
    prompt,
  ])
})

test.each(["pi", "omp"])("Pi selects the Other provider extension for %s chats and tasks", (id) => {
  const agent = getAgent(id)
  if (!agent) throw new Error(`Missing ${id}`)
  const options = {
    authMethod: "other-provider",
    provider: "openrouter",
    model: "org/coder:free",
    effort: "high", // A saved CLI preference cannot be used with the text-only extension.
  } as const
  const expected = [id, "--model", "pi-lab/org/coder:free"]
  expect(buildLaunchArgv(agent, options)).toEqual(expected)
  expect(buildNonInteractiveLaunchArgv(agent, "prompt", options)).toEqual([
    ...expected,
    "--print",
    "--",
    "prompt",
  ])
})

test.each(["pi", "omp"])("Pi picker choices take priority over saved %s terminal args", (id) => {
  const agent = getAgent(id)
  if (!agent) throw new Error(`Missing ${id}`)
  const terminalArgs = [
    "--model",
    "saved/model",
    "--provider=native",
    "--thinking",
    "low",
    "--api-key",
    "fixture",
    "--offline",
  ]
  expect(buildLaunchArgv(agent, { terminalArgs })).toEqual([id, ...terminalArgs])
  expect(buildLaunchArgv(agent, { terminalArgs, model: "native/chosen", effort: "high" })).toEqual([
    id,
    "--model",
    "native/chosen",
    "--thinking",
    "high",
    "--api-key",
    "fixture",
    "--offline",
  ])
  expect(
    buildLaunchArgv(agent, {
      authMethod: "other-provider",
      model: "chosen",
      terminalArgs: [
        ...terminalArgs,
        "--model=saved/model",
        "--provider",
        "native",
        "--api-key=dummy",
        "--api-key",
        "-synthetic-key",
        ...(id === "omp" ? ["--preset", "saved"] : []),
        "--thinking=medium",
      ],
    }),
  ).toEqual([id, "--model", "pi-lab/chosen", "--offline"])
})

test.each([
  "pi",
  "omp",
])("Pi protects %s terminal sessions from saved session and output flags", (id) => {
  const agent = getAgent(id)
  if (!agent) throw new Error(`Missing ${id}`)
  const session = newConversationId(id)
  const terminalArgs = [
    "--mode",
    "rpc",
    "--session-id=other",
    "--print",
    "-p",
    "--continue",
    "-c",
    "--no-session",
    "--session",
    "old",
    "--fork=old",
    "--resume",
    "-r",
    ...(id === "omp" ? ["old", "--restore", "another"] : []),
    "--no-skills",
    "--",
    "--mode",
    "text",
  ]
  expect(
    buildLaunchArgv(agent, { conversation: { id: session, resume: true }, terminalArgs }),
  ).toEqual([id, "--session-id", session, "--no-skills", "--", "--mode", "text"])
})

test("Pi keeps a prompt starting with @ as text instead of reading a local file", () => {
  const pi = getAgent("pi")
  if (!pi) throw new Error("Missing Pi")
  const prompt = "@again"
  expect(buildLaunchArgv(pi, { args: [prompt] })).toEqual(["pi", "--", " @again"])
  expect(buildNonInteractiveLaunchArgv(pi, prompt)).toEqual(["pi", "--print", "--", " @again"])
})

test("Pi leaves tool approval to the CLI and Oh My Pi honors explicit permission choices", () => {
  const pi = getAgent("pi")
  const omp = getAgent("omp")
  if (!pi || !omp) throw new Error("Missing Pi agents")
  expect(() => buildLaunchArgv(pi, { permissionMode: "full" })).toThrow("no permission mode")
  expect(buildLaunchArgv(omp, { permissionMode: "manual" })).toEqual([
    "omp",
    "--approval-mode",
    "always-ask",
  ])
  expect(buildNonInteractiveLaunchArgv(omp, "prompt", { permissionMode: "full" })).toEqual([
    "omp",
    "--approval-mode",
    "yolo",
    "--print",
    "--",
    "prompt",
  ])
})

test("agents with a one-shot run: exactly those buildNonInteractiveLaunchArgv supports", () => {
  for (const agent of BUILTIN_AGENTS) {
    const supported = (() => {
      try {
        buildNonInteractiveLaunchArgv(agent, "p")
        return true
      } catch {
        return false
      }
    })()
    expect(supportsOneShot(agent)).toBe(supported)
  }
  expect(supportsOneShot(getAgent("opencode") as TerminalAgent)).toBe(true)
  expect(supportsOneShot(getAgent("gemini") as TerminalAgent)).toBe(false)
})

test("picker permissions and keep unrelated CLI options", () => {
  const argv = (id: string, options: Parameters<typeof buildLaunchArgv>[1]) => {
    const agent = getAgent(id)
    if (!agent) throw new Error(id)
    return buildLaunchArgv(agent, options)
  }
  expect(argv("claude-code", { permissionMode: "plan" })).toEqual([
    "claude",
    "--permission-mode",
    "plan",
  ])
  expect(
    argv("codex", {
      permissionMode: "default",
      sandbox: "read-only",
      approvalPolicy: "on-request",
    }),
  ).toEqual(["codex", "--sandbox", "read-only", "--ask-for-approval", "on-request"])
  expect(argv("opencode", { permissionMode: "default" })).toEqual(["opencode", "--standalone"])
  expect(argv("gemini", { permissionMode: "accept-edits" })).toEqual([
    "agy",
    "--mode",
    "accept-edits",
  ])
  expect(() => argv("codex", { permissionMode: "plan" })).toThrow()
})

test("only explicit resume uses a known conversation on Codex and agy", () => {
  for (const [id, flag] of [
    ["codex", "resume"],
    ["gemini", "--conversation"],
  ] as const) {
    const agent = getAgent(id)
    if (!agent) throw Error("Missing agent")
    expect(launchesWithConversationId(id)).toBe(false)
    expect(
      buildLaunchArgv(agent, { conversation: { id: "saved", resume: true } }).slice(-2),
    ).toEqual([flag, "saved"])
    expect(buildLaunchArgv(agent, {})).not.toContain(flag)
  }
})

test("switching chat resumes the exact conversation with each native CLI", () => {
  for (const [id, argv] of [
    ["codex", ["resume", "thread"]],
    ["gemini", ["--conversation", "thread"]],
    ["claude-code", ["--resume", "thread"]],
  ] as const) {
    const agent = getAgent(id)
    if (!agent) throw Error("Missing agent")
    expect(
      buildLaunchArgv(agent, {
        permissionMode: "default",
        conversation: { id: "thread", resume: true },
      }),
    ).toEqual([agent.command, ...argv])
  }
})

test("permission flags require separate explicit automatic or YOLO choices", () => {
  for (const [id, auto, full] of [
    ["codex", ["--approve-for-me"], "--dangerously-bypass-approvals-and-sandbox"],
    ["gemini", ["--mode", "auto"], "--dangerously-skip-permissions"],
    ["claude-code", ["--permission-mode", "auto"], "--dangerously-skip-permissions"],
    ["opencode", ["--auto"], null],
  ] as const) {
    const agent = getAgent(id)
    if (!agent) throw new Error("Missing built-in agent")
    const base = [agent.command, ...(id === "opencode" ? ["--standalone"] : [])]
    const permissionMode = id === "codex" ? "approve-for-me" : "auto"
    expect(buildLaunchArgv(agent)).toEqual(base)
    expect(buildLaunchArgv(agent, { permissionMode })).toEqual([...base, ...auto])
    if (full) expect(buildLaunchArgv(agent, { permissionMode: "full" })).toEqual([...base, full])
    else expect(() => buildLaunchArgv(agent, { permissionMode: "full" })).toThrow()
    if (supportsOneShot(agent)) {
      expect(buildNonInteractiveLaunchArgv(agent, "prompt").join(" ")).not.toMatch(
        /--dangerously|--auto/,
      )
      expect(buildNonInteractiveLaunchArgv(agent, "prompt", { permissionMode })).toEqual(
        expect.arrayContaining([...auto]),
      )
    }
  }
})

test("saved Codex permission choices use options accepted by exec", () => {
  const agent = getAgent("codex")
  if (!agent) throw new Error("Missing Codex")
  for (const permissionMode of ["workspace-write", "read-only"]) {
    const args = buildNonInteractiveLaunchArgv(agent, "prompt", { permissionMode })
    expect(args).not.toContain("--ask-for-approval")
    expect(args).toEqual(
      expect.arrayContaining([
        "--sandbox",
        permissionMode,
        'approval_policy="on-request"',
        'approvals_reviewer="user"',
      ]),
    )
  }
})

test("interactive permissions stay effective when saved arguments conflict", () => {
  for (const [id, permissionMode, flags] of [
    [
      "claude-code",
      "manual",
      ["--dangerously-skip-permissions", "--permission-mode", "bypassPermissions"],
    ],
    ["gemini", "plan", ["--dangerously-skip-permissions", "--mode=auto"]],
    ["opencode", "default", ["--auto"]],
    ["omp", "manual", ["--auto-approve", "--approval-mode", "yolo", "--approval-mode=yolo"]],
    [
      "codex",
      "read-only",
      [
        "--approve-for-me",
        "--sandbox",
        "danger-full-access",
        "-sdanger-full-access",
        "-anever",
        '-capprovals_reviewer="auto_review"',
        "-c",
        'approval_policy="never"',
      ],
    ],
  ] as const) {
    const agent = getAgent(id)
    if (!agent) throw Error("Missing CLI")
    const terminalArgs = [...flags, "--fixture"]
    expect(buildLaunchArgv(agent, { permissionMode, terminalArgs })).toEqual([
      ...buildLaunchArgv(agent, { permissionMode }),
      "--fixture",
    ])
    expect(buildLaunchArgv(agent, { terminalArgs })).toEqual([
      ...buildLaunchArgv(agent),
      ...terminalArgs,
    ])
  }
})

test("a model id that names its effort is never sent with a second effort", () => {
  const agent = getAgent("gemini")
  if (!agent) throw new Error("Missing Gemini")
  const named = buildLaunchArgv(agent, { model: "gemini-4-neon-medium", effort: "high" })
  expect(named).toContain("gemini-4-neon-medium")
  expect(named).not.toContain("--effort")
  expect(buildLaunchArgv(agent, { model: "gemini-pro-orchestrator", effort: "high" })).toEqual(
    expect.arrayContaining(["--effort", "high"]),
  )
})
