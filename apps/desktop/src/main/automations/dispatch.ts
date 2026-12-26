import {
  type Automation,
  type AutomationRun,
  automationRuns,
  getAgentSettingsOrDefaults,
  projects,
} from "@pi-lab/local-db"
import { buildNonInteractiveLaunchArgv, getAgent } from "@pi-lab/shared"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { isGitRepo } from "../git"
import { nativeText } from "../i18n/nativeLanguage"
import { apiKeyLaunchEnvironment, applyAuthEnvironment } from "../setup/apiKeyEnvironment"
import { acquireAgentLaunchSlot } from "../trpc/agentLaunchGuard"
import type { AppContext } from "../trpc/context"
import { startAgentSession } from "../trpc/sessions/sessions"
import type {
  NonInteractiveProcessResult,
  StartedNonInteractiveProcess,
} from "./nonInteractiveRunner"
import { createWorkflowLifecycleReporter } from "./workflowLifecycle"

const runningProjects = new Map<string, string>()

/** Report only routines attached to a live process in this app session. */
export function hasRunningProjectAutomation(projectId: string): boolean {
  return [...runningProjects.values()].includes(projectId)
}

/**
 * Fire one automation once. Interactive runs
 * are targeted to a PTY agent session whose activity monitor owns the later
 * terminal transition. Non-interactive runs spawn a supported one-shot CLI and
 * follow its actual process lifecycle. This is the single "what happens on
 * fire" step the scheduler and `runNow` both call, so a scheduled fire and a
 * manual fire are identical except for who computes `scheduledFor`.
 *
 * Overlap / double-fire guard: a run row is inserted *up front* with
 * `state: "pending"`, conflicting on the unique `(automationId, scheduledFor)`
 * index. If another tick already inserted a row for this occurrence, the insert
 * is a no-op (`onConflictDoNothing` returns nothing) and we bail — the
 * occurrence has already been claimed. `runNow` uses a fresh `Date.now()`
 * `scheduledFor` so a manual run never collides with the regular cadence.
 *
 * Returns the run row (created or the one already covering this occurrence), or
 * `null` when the occurrence was already claimed by a concurrent fire.
 */
export async function dispatchAutomation(
  ctx: AppContext,
  args: { automation: Automation; scheduledFor: number },
): Promise<AutomationRun | null> {
  const { automation, scheduledFor } = args

  const run = claimAutomationRun(ctx, automation, scheduledFor)
  return run ? launchRoutineAgent(ctx, automation, run, "policy") : null
}

export function claimAutomationRun(
  ctx: AppContext,
  automation: Automation,
  scheduledFor: number,
): AutomationRun | null {
  // Claim the occurrence: insert a pending run, no-op on conflict (overlap guard).
  const claimed = ctx.db
    .insert(automationRuns)
    .values({
      automationId: automation.id,
      projectId: automation.projectId,
      scheduledFor,
      state: "pending",
    })
    .onConflictDoNothing({
      target: [automationRuns.automationId, automationRuns.scheduledFor],
    })
    .returning()
    .all()

  return claimed[0] ?? null
}

/** After claiming a run, start its agent with the chosen workspace policy. */
export async function launchRoutineAgent(
  ctx: AppContext,
  automation: Automation,
  run: AutomationRun,
  workspaceMode: "main" | "policy" | "worktree",
): Promise<AutomationRun> {
  if (automation.executionMode === "noninteractive") {
    return dispatchNonInteractiveAutomation(ctx, automation, run)
  }

  try {
    await startAgentSession(ctx, {
      projectId: automation.projectId,
      agentId: automation.agentId,
      prompt: automation.prompt,
      name: automation.name,
      workflowRunId: run.id,
      workspaceMode,
      origin: "routine",
    })
    // The activity monitor records the pending-to-running transition during
    // startAgentSession, including the single launch timestamp.
    const updated = ctx.db.select().from(automationRuns).where(eq(automationRuns.id, run.id)).get()
    return updated ?? run
  } catch (error) {
    return failAutomationRun(ctx, automation, run, error)
  }
}

export function failAutomationRun(
  ctx: AppContext,
  automation: Automation,
  run: AutomationRun,
  error: unknown,
): AutomationRun {
  const message = error instanceof Error ? error.message : "Failed to run routine"
  const updated = ctx.db
    .update(automationRuns)
    .set({ state: "failed", error: message, completedAt: Date.now() })
    .where(eq(automationRuns.id, run.id))
    .returning()
    .get()
  const failed = updated ?? run
  ctx.notificationService.notify({
    eventType: "workflowFailure",
    title: nativeText("Routine failed"),
    body: message,
    target: { type: "workflow", workflowId: automation.id, runId: run.id },
  })
  return failed
}

async function dispatchNonInteractiveAutomation(
  ctx: AppContext,
  automation: Automation,
  run: AutomationRun,
): Promise<AutomationRun> {
  const lifecycle = createWorkflowLifecycleReporter(
    { db: ctx.db, notifications: ctx.notificationService },
    {
      source: "noninteractive",
      workflowId: automation.id,
      runId: run.id,
      workflowName: automation.name,
    },
  )

  try {
    const project = ctx.db
      .select()
      .from(projects)
      .where(eq(projects.id, automation.projectId))
      .get()
    if (!project) throw new Error(`No project ${automation.projectId}`)

    const agent = getAgent(automation.agentId, ctx.agentCatalog)
    if (!agent) throw new Error(`No agent ${automation.agentId}`)

    const [catalogCommand, ...args] = buildNonInteractiveLaunchArgv(
      agent,
      automation.prompt,
      getAgentSettingsOrDefaults(ctx.db).launchDefaults[agent.id],
    )
    const configuredCommand = getAgentSettingsOrDefaults(ctx.db).executableOverrides[
      agent.id
    ]?.trim()
    const candidate = configuredCommand || catalogCommand
    const command = candidate ? await ctx.resolveAgentExecutable(candidate) : null
    if (!command) {
      throw new Error(
        `${agent.label} is not available at ${candidate || "(no executable configured)"}. Configure its executable path in Settings → Agents & worktrees.`,
      )
    }

    const auth = await apiKeyLaunchEnvironment(
      ctx.db,
      ctx.credentialCipher,
      agent,
      getAgentSettingsOrDefaults(ctx.db).launchDefaults[agent.id]?.authMethod,
      ctx,
    )

    const gitAvailable = await isGitRepo(project.repoPath)
    const releaseAgentSlot = acquireAgentLaunchSlot({
      projectId: project.id,
      gitAvailable,
      liveAgentCount: () => ctx.activityMonitor.liveAgentCount(project.id),
    })
    let started: StartedNonInteractiveProcess
    let endActivity: () => void
    try {
      const launchEnvironment = await ctx.getAgentLaunchEnvironment()
      started = await ctx.runNonInteractiveProcess({
        metadata: {
          kind: "automation",
          runId: run.id,
          workflowId: automation.id,
          workflowName: automation.name,
          agentLabel: agent.label,
          projectId: project.id,
          gitAvailable: String(gitAvailable),
        },
        command,
        args: [...(auth.args ?? []), ...args],
        cwd: project.repoPath,
        env: applyAuthEnvironment({ ...launchEnvironment, ...agent.env }, auth),
      })
      lifecycle.started()
      endActivity = ctx.caffeine.beginMeaningfulActivity(`workflow:${run.id}`)
    } catch (error) {
      releaseAgentSlot()
      throw error
    }
    runningProjects.set(run.id, project.id)
    void started.completion
      .then(
        async (result) => {
          releaseAgentSlot()
          endActivity()
          if (result.code === 0 && result.signal === null && result.error === null) {
            lifecycle.completed()
            await started.acknowledge?.()
            return
          }
          lifecycle.failed(nonInteractiveFailure(agent.label, result))
          await started.acknowledge?.()
        },
        (error) => {
          releaseAgentSlot()
          endActivity()
          lifecycle.failed(
            error instanceof Error
              ? `${agent.label} process failed: ${error.message}`
              : `${agent.label} process failed`,
          )
        },
      )
      .finally(() => runningProjects.delete(run.id))
      .catch((error) => {
        console.warn(
          `[pi-lab] failed to persist workflow ${run.id} process lifecycle: ${String(error)}`,
        )
      })
  } catch (error) {
    lifecycle.failed(error instanceof Error ? error.message : "Failed to run routine")
  }

  return ctx.db.select().from(automationRuns).where(eq(automationRuns.id, run.id)).get() ?? run
}

/** Resume durable workflow reporting without launching the agent a second time. */
export function restoreAutomationProcess(
  ctx: AppContext,
  rawMetadata: Record<string, string>,
  started: StartedNonInteractiveProcess,
): Promise<void> {
  const metadata = z
    .object({
      workflowId: z.string(),
      runId: z.string(),
      workflowName: z.string(),
      projectId: z.string(),
      gitAvailable: z.enum(["true", "false"]),
      agentLabel: z.string(),
    })
    .parse(rawMetadata)
  const lifecycle = createWorkflowLifecycleReporter(
    { db: ctx.db, notifications: ctx.notificationService },
    {
      source: "noninteractive",
      workflowId: metadata.workflowId,
      runId: metadata.runId,
      workflowName: metadata.workflowName,
    },
  )
  lifecycle.started()
  const release = acquireAgentLaunchSlot({
    projectId: metadata.projectId,
    gitAvailable: metadata.gitAvailable === "true",
    liveAgentCount: () => ctx.activityMonitor.liveAgentCount(metadata.projectId),
  })
  const endActivity = ctx.caffeine.beginMeaningfulActivity(`workflow:${metadata.runId}`)
  runningProjects.set(metadata.runId, metadata.projectId)
  return started.completion
    .then(async (result) => {
      release()
      endActivity()
      if (result.code === 0 && result.signal === null && result.error === null)
        lifecycle.completed()
      else lifecycle.failed(nonInteractiveFailure(metadata.agentLabel, result))
      await started.acknowledge?.()
    })
    .finally(() => runningProjects.delete(metadata.runId))
}

export function nonInteractiveFailure(
  agentLabel: string,
  result: NonInteractiveProcessResult,
): string {
  if (result.error) return `${agentLabel} process failed: ${result.error}`
  const exit =
    result.signal !== null
      ? `after signal ${result.signal}`
      : result.code !== null
        ? `with code ${result.code}`
        : "without an exit status"
  const detail = result.stderr.trim()
  return `${agentLabel} exited ${exit}${detail ? `: ${detail}` : ""}`
}

/** The signature the scheduler injects to fire a due automation. */
export type FireAutomation = (args: {
  automation: Automation
  scheduledFor: number
}) => Promise<unknown>
