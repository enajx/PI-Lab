import { describe, expect, test } from "vitest"
import { ActivityRegistry } from "./registry"
import {
  type ActivityClock,
  type ActivityRegistryChange,
  type ActivityScheduler,
  type ActivityTimer,
  IDLE_FALLBACK_MS,
  type RegisterAgentActivity,
  WAITING_CONFIRMATION_MS,
} from "./types"

interface ScheduledTask {
  at: number
  callback: () => void
  cancelled: boolean
}

class ManualTime implements ActivityClock, ActivityScheduler {
  private current = 1_000
  private readonly tasks: ScheduledTask[] = []

  now(): number {
    return this.current
  }

  schedule(delayMs: number, callback: () => void): ActivityTimer {
    const task = { at: this.current + delayMs, callback, cancelled: false }
    this.tasks.push(task)
    return {
      cancel: () => {
        task.cancelled = true
      },
    }
  }

  advance(ms: number): void {
    const target = this.current + ms
    while (true) {
      const next = this.tasks
        .filter((task) => !task.cancelled && task.at <= target)
        .sort((left, right) => left.at - right.at)[0]
      if (!next) break
      next.cancelled = true
      this.current = next.at
      next.callback()
    }
    this.current = target
  }
}

const AGENT_SESSION: RegisterAgentActivity = {
  sessionId: "session-agent",
  projectId: "project-1",
  workspaceId: "workspace-1",
  agentId: "claude-code",
  workflowRunId: null,
  origin: "project",
  turnArmed: false,
}

const WORKFLOW_SESSION: RegisterAgentActivity = {
  sessionId: "session-workflow",
  projectId: "project-1",
  workspaceId: "workspace-2",
  agentId: "codex",
  workflowRunId: "run-1",
  origin: "project",
  turnArmed: true,
}

function setup(): {
  time: ManualTime
  registry: ActivityRegistry
  changes: ActivityRegistryChange[]
} {
  const time = new ManualTime()
  const registry = new ActivityRegistry({ clock: time, scheduler: time })
  const changes: ActivityRegistryChange[] = []
  registry.subscribe((change) => changes.push(change))
  return { time, registry, changes }
}

/** Claude Code's idle input box at the bottom of a `cols`-wide screen (cleaned capture). */
function claudeInputBox(cols: number): string {
  const rule = "─".repeat(cols)
  return [
    "❯ Reply with the single word ok",
    "",
    "⏺ ok",
    "",
    rule,
    "❯ ",
    rule,
    "  Model · example-project",
    "  ⏸ manual mode on",
  ].join("\n")
}

/**
 * A Claude Code 2.1 Bash permission prompt (captured at 80 columns, folder
 * made generic). `marker` is the blinking glyph before the pending tool call:
 * "⏺" or " ".
 */
function claudeBashPermission(marker: string): string {
  const dashed = "╌".repeat(80)
  return [
    "",
    "❯ Run the shell command: touch verify-hi.txt",
    "",
    `${marker} Creating empty file verify-hi.txt`,
    "  ⎿  $ touch verify-hi.txt",
    "",
    "─".repeat(80),
    " Bash command",
    ' Tip: auto mode handles these prompts for you — choose "switch to auto mode"',
    " below",
    " Create empty file verify-hi.txt",
    dashed,
    " touch verify-hi.txt",
    dashed,
    " Do you want to proceed?",
    " ❯ 1. Yes",
    "   2. Yes, and always allow access to",
    "      /private/var/folders/xx/000000000000000000000000000000/T/pi-lab-mobile-te",
    "      st/data/worktrees/00000000-0000-4000-8000-000000000000/agent-mwnka2tj",
    "      from this project",
    "   3. Yes, and switch to auto mode · auto mode handles these prompts for you",
    "   4. No",
    "",
    " Esc to cancel · Tab to amend",
  ].join("\n")
}

function activityPhases(changes: readonly ActivityRegistryChange[]): string[] {
  return changes.flatMap((change) => change.activityEvents.map((event) => event.phase))
}

describe("ActivityRegistry agent lifecycle", () => {
  test("retires history after all final listeners, including reentrant publications", () => {
    const { registry } = setup()
    registry.register(AGENT_SESSION)
    registry.register({ ...AGENT_SESSION, sessionId: "second" })
    const released: string[] = []
    let nested = false
    registry.subscribe((change) => {
      for (const record of change.snapshot.sessions) {
        if (record.state !== "exited") continue
        registry.retireExited(record.sessionId)
        if (!nested) {
          nested = true
          registry.processExited("second", null)
        }
      }
    })
    registry.subscribe((change) => {
      for (const event of change.activityEvents) {
        if (event.phase !== "release" || !event.sessionId) continue
        expect(registry.get(event.sessionId)?.state).toBe("exited")
        released.push(event.sessionId)
      }
    })
    registry.processExited(AGENT_SESSION.sessionId, null)
    expect(released.sort()).toEqual(["second", AGENT_SESSION.sessionId].sort())
    expect(registry.snapshot().sessions).toHaveLength(0)
  })

  test("does not claim the initial blank prompt as a completed turn", () => {
    const { registry, time } = setup()
    registry.register(AGENT_SESSION)

    registry.observeRenderedScreen(AGENT_SESSION.sessionId, "Claude Code\n\n❯ ")
    time.advance(WAITING_CONFIRMATION_MS)

    expect(registry.get(AGENT_SESSION.sessionId)).toMatchObject({
      state: "waiting",
      waitingReason: "initial-prompt",
      waitingEpisode: 1,
      origin: "project",
      turnArmed: false,
    })
    expect(registry.claimWaitingNotification(AGENT_SESSION.sessionId)).toBeNull()
  })

  test("confirms an armed turn prompt after two seconds and notifies once per waiting episode", () => {
    const { registry, time, changes } = setup()
    registry.register(AGENT_SESSION)
    registry.userSubmitted(AGENT_SESSION.sessionId)

    registry.observeRenderedScreen(AGENT_SESSION.sessionId, "Claude Code\n\n❯ ")
    time.advance(WAITING_CONFIRMATION_MS - 1)
    expect(registry.get(AGENT_SESSION.sessionId)?.state).toBe("working")

    time.advance(1)
    expect(registry.get(AGENT_SESSION.sessionId)).toMatchObject({
      state: "waiting",
      waitingReason: "turn-complete",
      waitingEpisode: 1,
    })
    expect(registry.claimWaitingNotification(AGENT_SESSION.sessionId)?.waitingEpisode).toBe(1)
    expect(registry.claimWaitingNotification(AGENT_SESSION.sessionId)).toBeNull()

    registry.userSubmitted(AGENT_SESSION.sessionId)
    expect(registry.get(AGENT_SESSION.sessionId)).toMatchObject({
      state: "working",
      waitingReason: null,
    })
    registry.observeRenderedScreen(AGENT_SESSION.sessionId, "Claude Code\n\n❯ ")
    time.advance(WAITING_CONFIRMATION_MS)
    expect(registry.get(AGENT_SESSION.sessionId)?.waitingEpisode).toBe(2)
    expect(registry.claimWaitingNotification(AGENT_SESSION.sessionId)?.waitingEpisode).toBe(2)
    expect(activityPhases(changes)).toEqual([
      "acquire",
      "working",
      "release",
      "idle",
      "acquire",
      "release",
      "idle",
    ])
  })

  test("requires permission and question screens to remain stable before waiting", () => {
    const { registry, time } = setup()
    registry.register(AGENT_SESSION)
    registry.userSubmitted(AGENT_SESSION.sessionId)

    registry.observeRenderedScreen(
      AGENT_SESSION.sessionId,
      "Do you want to proceed?\n❯ 1. Yes\n  2. No",
    )
    time.advance(1_000)
    registry.observeRenderedScreen(
      AGENT_SESSION.sessionId,
      "Question\nHow should Claude proceed?\n❯ 1. Carefully\n  2. Stop",
    )
    time.advance(1_001)
    expect(registry.get(AGENT_SESSION.sessionId)?.state).toBe("working")
    time.advance(999)
    expect(registry.get(AGENT_SESSION.sessionId)).toMatchObject({
      state: "waiting",
      waitingReason: "question",
    })
  })

  test("renewed qualifying output starts work and unchanged screen polling does not postpone idle", () => {
    const { registry, time } = setup()
    registry.register(AGENT_SESSION)
    registry.observeRenderedScreen(AGENT_SESSION.sessionId, "Claude Code\n\n❯ ")
    time.advance(WAITING_CONFIRMATION_MS)
    expect(registry.get(AGENT_SESSION.sessionId)?.state).toBe("waiting")

    registry.userSubmitted(AGENT_SESSION.sessionId)
    const output = "I found the failing test and am applying the fix now."
    registry.observeRenderedScreen(AGENT_SESSION.sessionId, output)
    expect(registry.get(AGENT_SESSION.sessionId)?.state).toBe("working")
    time.advance(IDLE_FALLBACK_MS - 1)
    registry.observeRenderedScreen(AGENT_SESSION.sessionId, output)
    time.advance(1)
    expect(registry.get(AGENT_SESSION.sessionId)).toMatchObject({
      state: "waiting",
      waitingReason: "idle",
      origin: "project",
      turnArmed: true,
    })
  })

  test("never applies the idle fallback without qualifying agent output", () => {
    const { registry, time } = setup()
    registry.register(AGENT_SESSION)
    registry.observeRenderedScreen(AGENT_SESSION.sessionId, "Thinking…")
    time.advance(IDLE_FALLBACK_MS * 2)
    expect(registry.get(AGENT_SESSION.sessionId)).toMatchObject({
      state: "working",
      lastQualifyingOutputAt: null,
    })
  })

  test("emits aggregate idle only after the last working session releases", () => {
    const { registry, time, changes } = setup()
    registry.register(AGENT_SESSION)
    registry.register({
      ...AGENT_SESSION,
      sessionId: "session-2",
      workspaceId: "workspace-2",
    })
    registry.processExited(AGENT_SESSION.sessionId, null)
    expect(activityPhases(changes)).toEqual(["acquire", "acquire", "release"])

    registry.observeRenderedScreen("session-2", "Codex\n\n› ")
    time.advance(WAITING_CONFIRMATION_MS)
    expect(activityPhases(changes)).toEqual(["acquire", "acquire", "release", "release", "idle"])
    expect(registry.snapshot()).toMatchObject({
      workingSessionIds: [],
      hasWorkingActivity: false,
    })
  })

  test("returns immutable copies rather than exposing registry state", () => {
    const { registry } = setup()
    const registered = registry.register(AGENT_SESSION)
    registered.state = "exited"
    const snapshotRecord = registry.snapshot().sessions[0]
    if (!snapshotRecord) throw new Error("Expected registered session")
    snapshotRecord.state = "waiting"
    expect(registry.get(AGENT_SESSION.sessionId)?.state).toBe("working")
  })

  test("keeps a finished turn as turn-complete across redraws and after unprompted work", () => {
    const { registry, time } = setup()
    registry.register(AGENT_SESSION)
    registry.userSubmitted(AGENT_SESSION.sessionId)
    registry.observeRenderedScreen(AGENT_SESSION.sessionId, claudeInputBox(80))
    time.advance(WAITING_CONFIRMATION_MS)
    expect(registry.get(AGENT_SESSION.sessionId)).toMatchObject({
      state: "waiting",
      waitingReason: "turn-complete",
      waitingEpisode: 1,
    })

    // A resize to 81 columns and back redraws the input box: new fingerprints.
    registry.observeRenderedScreen(AGENT_SESSION.sessionId, claudeInputBox(81))
    time.advance(WAITING_CONFIRMATION_MS)
    registry.observeRenderedScreen(AGENT_SESSION.sessionId, claudeInputBox(80))
    time.advance(WAITING_CONFIRMATION_MS)
    expect(registry.get(AGENT_SESSION.sessionId)).toMatchObject({
      state: "waiting",
      waitingReason: "turn-complete",
      waitingEpisode: 1,
    })

    // Work the user did not ask for (a background task's result) ends at the prompt again.
    registry.observeRenderedScreen(AGENT_SESSION.sessionId, "⏺ The background build finished.")
    expect(registry.get(AGENT_SESSION.sessionId)?.state).toBe("working")
    registry.observeRenderedScreen(AGENT_SESSION.sessionId, claudeInputBox(80))
    time.advance(WAITING_CONFIRMATION_MS)
    expect(registry.get(AGENT_SESSION.sessionId)).toMatchObject({
      state: "waiting",
      waitingReason: "turn-complete",
    })
  })

  test("confirms a Claude Code permission prompt whose tool marker blinks", () => {
    const { registry, time } = setup()
    registry.register(AGENT_SESSION)
    registry.userSubmitted(AGENT_SESSION.sessionId)

    // Claude Code blinks the ⏺ before the pending tool call about every 0.6 s.
    for (let frame = 0; frame < 6; frame += 1) {
      registry.observeRenderedScreen(
        AGENT_SESSION.sessionId,
        claudeBashPermission(frame % 2 === 0 ? "⏺" : " "),
      )
      time.advance(600)
    }
    expect(registry.get(AGENT_SESSION.sessionId)).toMatchObject({
      state: "waiting",
      waitingReason: "permission",
    })
  })

  test("restores a durable working record and preserves the original idle deadline", () => {
    const { registry, time } = setup()
    const restored = {
      ...registry.register(AGENT_SESSION),
      lastQualifyingOutputAt: time.now(),
    }
    registry.dispose()

    const recoveredChanges: ActivityRegistryChange[] = []
    const recovered = new ActivityRegistry({ clock: time, scheduler: time })
    recovered.subscribe((change) => recoveredChanges.push(change))
    time.advance(10_000)
    recovered.restore(restored)
    time.advance(IDLE_FALLBACK_MS - 10_001)
    expect(recovered.get(AGENT_SESSION.sessionId)?.state).toBe("working")
    time.advance(1)
    expect(recovered.get(AGENT_SESSION.sessionId)).toMatchObject({
      state: "waiting",
      waitingReason: "idle",
    })
    expect(activityPhases(recoveredChanges)).toEqual(["acquire", "release", "idle"])
  })
})

describe("ActivityRegistry interactive workflow lifecycle", () => {
  test("keeps permission waiting separate from completion, then completes at the normal prompt", () => {
    const { registry, time } = setup()
    expect(registry.register(WORKFLOW_SESSION).workflowState).toBe("pending")
    expect(registry.markWorkflowRunning(WORKFLOW_SESSION.sessionId)?.workflowState).toBe("running")

    registry.observeRenderedScreen(
      WORKFLOW_SESSION.sessionId,
      "Would you like to run this command?\n› 1. Yes, proceed\n  2. No",
    )
    time.advance(WAITING_CONFIRMATION_MS)
    expect(registry.get(WORKFLOW_SESSION.sessionId)).toMatchObject({
      state: "waiting",
      waitingReason: "permission",
      workflowState: "running",
      workflowCompletedAt: null,
    })

    registry.userSubmitted(WORKFLOW_SESSION.sessionId)
    registry.observeRenderedScreen(
      WORKFLOW_SESSION.sessionId,
      "Applied the requested changes and verified the tests.",
    )
    registry.observeRenderedScreen(WORKFLOW_SESSION.sessionId, "OpenAI Codex\n\n› ")
    time.advance(WAITING_CONFIRMATION_MS)
    const completed = registry.get(WORKFLOW_SESSION.sessionId)
    expect(completed).toMatchObject({
      state: "waiting",
      waitingReason: "turn-complete",
      workflowState: "completed",
    })
    expect(completed?.workflowCompletedAt).toBe(time.now())
  })

  test("later prompts and process exit cannot rewrite a completed workflow run", () => {
    const { registry, time } = setup()
    registry.register(WORKFLOW_SESSION)
    registry.markWorkflowRunning(WORKFLOW_SESSION.sessionId)
    registry.observeRenderedScreen(WORKFLOW_SESSION.sessionId, "OpenAI Codex\n\n› ")
    time.advance(WAITING_CONFIRMATION_MS)
    const completedAt = registry.get(WORKFLOW_SESSION.sessionId)?.workflowCompletedAt

    registry.userSubmitted(WORKFLOW_SESSION.sessionId)
    registry.observeRenderedScreen(WORKFLOW_SESSION.sessionId, "Fatal error: later ad-hoc turn")
    registry.processExited(WORKFLOW_SESSION.sessionId, "exit code 1")
    expect(registry.get(WORKFLOW_SESSION.sessionId)).toMatchObject({
      state: "exited",
      workflowState: "completed",
      workflowCompletedAt: completedAt,
      workflowFailureReason: null,
    })
  })

  test.each([
    [
      "process exit",
      (registry: ActivityRegistry) => registry.processExited("session-workflow", "exit 1"),
    ],
    [
      "fatal screen",
      (registry: ActivityRegistry) =>
        registry.observeRenderedScreen("session-workflow", "Fatal error: provider unavailable"),
    ],
    [
      "launch failure",
      (registry: ActivityRegistry) => registry.failLaunch("session-workflow", "command not found"),
    ],
  ])("marks an unfinished workflow failed on %s", (_name, fail) => {
    const { registry } = setup()
    registry.register(WORKFLOW_SESSION)
    fail(registry)
    expect(registry.get(WORKFLOW_SESSION.sessionId)).toMatchObject({
      state: "exited",
      workflowState: "failed",
    })
  })
})

describe("agent status from hooks", () => {
  const PROMPT = `${"─".repeat(40)}\n❯ \n${"─".repeat(40)}`

  test("hooks set working, waiting and done at once, without the screen's confirmation", () => {
    const { registry } = setup()
    registry.register(AGENT_SESSION)
    registry.observeHook("session-agent", { state: "waiting", reason: "permission" })
    expect(registry.get("session-agent")).toMatchObject({
      state: "waiting",
      waitingReason: "permission",
    })
    registry.observeHook("session-agent", { state: "working" })
    expect(registry.get("session-agent")?.state).toBe("working")
    registry.observeHook("session-agent", { state: "done" })
    expect(registry.get("session-agent")).toMatchObject({
      state: "waiting",
      waitingReason: "turn-complete",
    })
  })

  test("after a hook, screen output does not start a turn, but the screen still confirms waiting", () => {
    const { time, registry } = setup()
    registry.register(AGENT_SESSION)
    registry.observeHook("session-agent", { state: "done" })
    registry.observeRenderedScreen("session-agent", "Some redrawn reply text")
    expect(registry.get("session-agent")?.state).toBe("waiting")

    // A turn whose end no hook reports (interrupted): the prompt on screen ends it.
    registry.observeHook("session-agent", { state: "working" })
    registry.observeRenderedScreen("session-agent", PROMPT)
    time.advance(WAITING_CONFIRMATION_MS)
    expect(registry.get("session-agent")).toMatchObject({
      state: "waiting",
      waitingReason: "turn-complete",
    })
  })
})

describe("a submit that started no turn", () => {
  test("goes back to the wait before it, without a new notification episode", () => {
    const { registry } = setup()
    registry.register(AGENT_SESSION)
    registry.observeHook("session-agent", { state: "done" })
    const before = registry.get("session-agent")
    registry.claimWaitingNotification("session-agent")
    registry.userSubmitted("session-agent")
    expect(registry.get("session-agent")?.state).toBe("working")
    registry.undoSubmit("session-agent", {
      waitingReason: before?.waitingReason ?? null,
      waitingSince: before?.waitingSince ?? null,
    })
    expect(registry.get("session-agent")).toMatchObject({
      state: "waiting",
      waitingReason: "turn-complete",
      turnArmed: false,
      waitingEpisode: before?.waitingEpisode,
    })
    expect(registry.claimWaitingNotification("session-agent")).toBeNull()
  })
})

describe("an idle Claude Code prompt under a changing status line", () => {
  const screen = (status: string) =>
    [
      "⏺ You've hit your 5-hour limit · resets 6pm",
      "",
      "─".repeat(60),
      "❯ ",
      "─".repeat(60),
      `  ${status}`,
    ].join("\n")

  test("the prompt ends the turn even while the status line under it changes", () => {
    const { time, registry } = setup()
    registry.register({ ...AGENT_SESSION, turnArmed: true })
    registry.observeHook("session-agent", { state: "working" })
    for (let second = 0; second < 5; second += 1) {
      registry.observeRenderedScreen("session-agent", screen(`usage ${second}% · 12:0${second}`))
      time.advance(1_000)
    }
    expect(registry.get("session-agent")).toMatchObject({
      state: "waiting",
      waitingReason: "turn-complete",
    })
  })
})

test("a Codex plan menu without a permission hook asks for approval", () => {
  const { registry, time } = setup()
  const { sessionId } = AGENT_SESSION
  registry.register(AGENT_SESSION)
  registry.userSubmitted(sessionId)
  registry.observeRenderedScreen(
    sessionId,
    "Implement this plan?\n\n› 1. Yes, implement this plan\n  2. No, stay in Plan mode\n\n  enter select · esc back",
  )
  registry.observeHook(sessionId, { state: "working" })
  time.advance(WAITING_CONFIRMATION_MS)
  expect(registry.get(sessionId)?.waitingReason).toBe("permission")
})

test("a plain text request survives Stop and redraws, then clears on the answer", () => {
  const { registry, time } = setup()
  const { sessionId } = AGENT_SESSION
  registry.register(AGENT_SESSION)
  registry.userSubmitted(sessionId)
  const question = "• Is the plot ready?\n›\n? for shortcuts"
  registry.observeRenderedScreen(sessionId, question)
  registry.observeHook(sessionId, { state: "working" })
  registry.observeHook(sessionId, { state: "done" })
  time.advance(WAITING_CONFIRMATION_MS)
  expect(registry.get(sessionId)?.waitingReason).toBe("question")
  registry.userSubmitted(sessionId)
  expect(registry.get(sessionId)?.waitingReason).toBeNull()
  registry.observeRenderedScreen(
    sessionId,
    "• Is the plot ready?\n› yes\n• Thanks.\n›\n? for shortcuts",
  )
  time.advance(WAITING_CONFIRMATION_MS)
  expect(registry.get(sessionId)?.waitingReason).toBe("turn-complete")
})

test("ordinary redraws preserve a plain text question but clear a closed menu", () => {
  const { registry, time } = setup()
  const { sessionId } = AGENT_SESSION
  registry.register(AGENT_SESSION)
  registry.observeHook(sessionId, { state: "done", asksQuestion: true })
  registry.observeRenderedScreen(sessionId, "❯")
  time.advance(WAITING_CONFIRMATION_MS)
  expect(registry.get(sessionId)?.waitingReason).toBe("question")
  registry.userSubmitted(sessionId)
  registry.observeHook(sessionId, { state: "waiting", reason: "question" })
  registry.observeRenderedScreen(sessionId, "❯")
  time.advance(WAITING_CONFIRMATION_MS)
  expect(registry.get(sessionId)?.waitingReason).toBe("turn-complete")
})
