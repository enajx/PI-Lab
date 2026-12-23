import {
  type Automation,
  type AutomationRun,
  agentSessions,
  automationRuns,
  type Project,
  projects,
} from "@pi-lab/local-db"
import { eq } from "drizzle-orm"
import type { EventDetails, Trigger } from "../../shared/triggers"
import type { AppContext } from "../trpc/context"
import { discoverSkills } from "../trpc/science/skills/skills"
import { createTask, listProjectTasks } from "../trpc/science/tasks/store"
import { terminalRouter } from "../trpc/terminal/terminal"
import {
  claimAutomationRun,
  failAutomationRun,
  launchRoutineAgent,
  nonInteractiveFailure,
} from "./dispatch"
import { runNonInteractiveProcess } from "./nonInteractiveRunner"

/** Expand the user's template once per event, or once for the full JSON batch. */
function render(template: string, events: EventDetails[]): string {
  if (!template.trim()) return JSON.stringify(events)
  if (!events.length) return template
  const batch = template.includes("{{events}}")
  return (batch ? events.slice(0, 1) : events)
    .map((event) =>
      template.replace(/\{\{(\w+)\}\}/g, (_, key: string) =>
        key === "events"
          ? JSON.stringify(events)
          : Object.hasOwn(event, key)
            ? (event[key] ?? "")
            : "",
      ),
    )
    .join("\n")
}

/** Keep all external values out of the shell's command text. */
async function script(
  ctx: AppContext,
  project: Project,
  command: string,
  events: EventDetails[],
): Promise<void> {
  const fields: Record<string, string> = {}
  for (const key of new Set(events.flatMap((event) => Object.keys(event)))) {
    if (/^\w+$/.test(key))
      fields[`PI_LAB_${key.toUpperCase()}`] = events.map((event) => event[key] ?? "").join("\n")
  }
  const started = await runNonInteractiveProcess({
    command: "/bin/sh",
    args: ["-c", command],
    cwd: project.repoPath,
    env: {
      ...(await ctx.getAgentLaunchEnvironment()),
      ...fields,
      PI_LAB_PROJECT_ID: project.id,
      PI_LAB_PROJECT_PATH: project.repoPath,
      PI_LAB_EVENTS: JSON.stringify(events),
    },
    timeoutMs: 60_000,
  })
  const result = await started.completion
  if (result.code !== 0 || result.signal || result.error)
    throw new Error(nonInteractiveFailure("Script", result))
}

async function addTodo(project: Project, text: string): Promise<void> {
  const { sources } = await listProjectTasks([project])
  const source = sources[0]
  if (!source || (source.state !== "ready" && source.state !== "missing"))
    throw new Error(source?.error ?? "Choose a TODO file for this project first.")
  const [title, ...details] = text.trim().split(/\r?\n/)
  if (!title) throw new Error("Missing TODO title")
  await createTask({
    project,
    relPath: source.relPath ?? "TODO.md",
    expectedRevision: source.revision,
    fields: {
      title,
      details: details.join("\n"),
      status: "planned",
      priority: null,
      labels: [],
      owner: null,
      rq: null,
      review: null,
      blocks: [],
      blockedBy: [],
      related: [],
      resourceTags: [],
      issue: null,
    },
  })
}

async function sendMessage(
  ctx: AppContext,
  project: Project,
  sessionId: string,
  runId: string,
  text: string,
): Promise<void> {
  const session = ctx.db
    .select()
    .from(agentSessions)
    .where(eq(agentSessions.sessionId, sessionId))
    .get()
  if (
    !session ||
    session.projectId !== project.id ||
    session.state === "exited" ||
    (await ctx.sessionState(sessionId)) !== "alive"
  ) {
    throw new Error("The selected agent is no longer running in this project.")
  }
  const target = ctx.activityMonitor
    .liveAgents(project.id)
    .find((agent) => agent.sessionId === sessionId)
  if (target?.waitingReason === "permission" || target?.waitingReason === "question")
    throw Error("The agent is waiting for your answer. No routine message was sent.")
  // One compose-line submission. External fields cannot inject terminal controls or additional Enter presses.
  await terminalRouter.createCaller(ctx).sendMessage({
    sessionId,
    messageId: runId,
    clientId: "routine",
    text: text.replace(/\p{Cc}+/gu, " "),
  })
}

/** Claim before any effect. Agent sessions and one-shot processes own their subsequent transitions. */
export async function runAction(
  ctx: AppContext,
  automation: Automation,
  scheduledFor: number,
  trigger: Trigger,
  events: EventDetails[],
): Promise<AutomationRun | null> {
  const run = claimAutomationRun(ctx, automation, scheduledFor)
  if (!run) return null
  try {
    const project = ctx.db
      .select()
      .from(projects)
      .where(eq(projects.id, automation.projectId))
      .get()
    if (!project) throw new Error("Routine project is missing")
    const { action, target, cwd } = trigger
    const text = action === "script" ? automation.prompt : render(automation.prompt, events)
    if (action === "agent" || action === "skill") {
      let prompt = text
      if (action === "skill") {
        const catalog = await discoverSkills(project.repoPath, ctx.skillsHomeDir)
        const skill = catalog.skills.find((entry) => entry.path === target)
        if (!skill) throw new Error(`Skill "${target}" was not found`)
        prompt = `Use the ${skill.slug} skill. Its SKILL.md is at ${skill.path}. Follow its instructions.\n${text}`
      }
      if (cwd === "worktree" && automation.executionMode === "noninteractive")
        throw new Error("A new worktree requires an interactive agent")
      // A substituted value beginning with '-' must never become an agent CLI option.
      if (prompt.startsWith("-")) prompt = `Task: ${prompt}`
      return await launchRoutineAgent(
        ctx,
        // The session name becomes a Git branch. Routine names can contain spaces and are reused.
        {
          ...automation,
          prompt,
          name: automation.executionMode === "interactive" ? `routine-${run.id}` : automation.name,
        },
        run,
        cwd === "worktree" || cwd === "main" ? cwd : "policy",
      )
    }
    ctx.db
      .update(automationRuns)
      .set({ state: "running", launchedAt: Date.now() })
      .where(eq(automationRuns.id, run.id))
      .run()
    switch (action) {
      case "message":
        await sendMessage(ctx, project, target, run.id, text)
        break
      case "notification":
        ctx.notificationService.notify({
          eventType: "workflowCompletion",
          title: automation.name,
          body: text,
          target: { type: "workflow", workflowId: automation.id, runId: run.id },
        })
        break
      case "script":
        await script(ctx, project, text, events)
        break
      case "todo":
        await addTodo(project, text)
        break
    }
    return (
      ctx.db
        .update(automationRuns)
        .set({ state: "completed", completedAt: Date.now() })
        .where(eq(automationRuns.id, run.id))
        .returning()
        .get() ?? null
    )
  } catch (error) {
    return failAutomationRun(ctx, automation, run, error)
  }
}
